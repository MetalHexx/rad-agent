import { describe, expect, it } from "vitest";
import { deleteBranch, updatePull } from "../../../src/github/pulls.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { decline } from "../../../src/work/decide.js";
import { createFinder } from "../../../src/work/find.js";
import { writeIntent } from "../../../src/work/intent.js";
import { foundWords } from "../../../src/work/agent-words.js";
import { DAY, TEAM, read, seed, setup } from "./harness.js";

const PEOPLE = ["dana-reyes", "sam-ortiz", "erin-ng"];
const DOMAINS = ["claims", "billing", "payments", "support", "ops"];

const dayOf = (i: number): string => new Date(Date.UTC(2022, 0, 1 + i)).toISOString().slice(0, 10);

/** `count` accepted items on main, one a day from 2022-01-01, each by one of three people, in one of five domains. */
function accepted(count: number): Record<string, string> {
  const files: Record<string, string> = { "team/team.yml": TEAM };
  for (let i = 0; i < count; i += 1) {
    const day = dayOf(i);
    const id = `${day}-item-${i}`;
    const body = `# Item ${i}\n\n${i % 3 === 0 ? "This one is about refunds." : "This one is about something else."}\n`;
    files[`work/${day.slice(0, 4)}/${id}/intent.md`] = writeIntent({ version: 1, title: `Item ${i}`, askedBy: PEOPLE[i % 3]!, date: day, domains: [DOMAINS[i % 5]!], body });
  }
  return files;
}

const operations = (h: ReturnType<typeof setup>, name: string) => h.world.requests.filter((r) => r.operation === name);
const treeReads = (h: ReturnType<typeof setup>) => h.world.requests.filter((r) => r.method === "GET" && r.path.includes("/git/trees/"));

describe("find", () => {
  it("looks at 300 of 1,200 accepted items for the words, reads 50 at a time, and says so", async () => {
    const h = setup({ files: accepted(1200) });
    const find = createFinder();
    const found = await find(h.src, { words: "refunds" });
    expect(found).toMatchObject({ looked: 300, of: 1200, total: 100 });
    expect(found.items).toHaveLength(10);
    expect(found.items.every((item) => item.state === "accepted" && item.excerpt?.includes("refunds"))).toBe(true);
    const ids = found.items.map((item) => item.id);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(found.items[0]!.id).toBe(`${dayOf(1197)}-item-1197`);

    const texts = operations(h, "Texts");
    expect(texts).toHaveLength(1 + 6);
    for (const request of texts.slice(1)) expect((request.body as { query: string }).query.match(/\bt\d+:/g)!.length).toBeLessThanOrEqual(50);
    expect(h.world.unexpected).toEqual([]);
  });

  it("says so when GitHub cut the list of accepted items short", async () => {
    const h = setup({ files: accepted(5) });
    expect((await createFinder()(h.src, {})).cut).toBe(false);
    h.repo.truncatedTrees = true;
    const cut = await createFinder()(h.src, {});
    expect(cut.cut).toBe(true);
    expect(foundWords(cut, 1)).toContain("GitHub cut its list of accepted items short, so some may be missing.");
  });

  it("remembers texts by blob id and the tree by its id, so asking again reads nothing new", async () => {
    const h = setup({ files: accepted(400) });
    const find = createFinder();
    await find(h.src, { words: "refunds" });
    const reads = operations(h, "Texts").length;
    const trees = treeReads(h).length;
    const again = await find(h.src, { words: "refunds", page: 2 });
    expect(operations(h, "Texts")).toHaveLength(reads + 1);
    expect(treeReads(h)).toHaveLength(trees);
    expect(again.items).toHaveLength(10);
    expect(again.items[0]!.id).not.toBe((await find(h.src, { words: "refunds" })).items[0]!.id);
  });

  it("reads only the page when nothing needs the text, and filters by day and state for free", async () => {
    const h = setup({ files: accepted(1200) });
    const find = createFinder();
    const everything = await find(h.src, {});
    expect(everything).toMatchObject({ total: 1200, looked: 1200, of: 1200 });
    expect(everything.items).toHaveLength(10);
    expect(operations(h, "Texts")).toHaveLength(2);

    const january = await find(h.src, { from: "2022-01-03", to: "2022-01-05" });
    expect(january.items.map((item) => item.date)).toEqual(["2022-01-05", "2022-01-04", "2022-01-03"]);
    expect(january).toMatchObject({ total: 3, of: 3 });
    expect(await find(h.src, { from: "not a day", to: "2022-01-02" })).toMatchObject({ total: 2 });
    expect(await find(h.src, { state: "declined" })).toMatchObject({ total: 0, of: 0 });
  });

  it("checks who asked an accepted one, and the domain, in its text", async () => {
    const h = setup({ files: accepted(30) });
    const find = createFinder();
    const hers = await find(h.src, { person: "@Dana-Reyes" });
    expect(hers.total).toBe(10);
    expect(hers.items.every((item) => item.who === "dana-reyes")).toBe(true);
    const claims = await find(h.src, { domain: "CLAIMS" });
    expect(claims.total).toBe(6);
    expect(claims.items.every((item) => item.domains.includes("claims"))).toBe(true);
    const both = await find(h.src, { person: "dana-reyes", domain: "claims", words: "refunds" });
    expect(both.total).toBe(2);
    expect((await find(h.src, { words: "refunds nothing-like-this" })).total).toBe(0);
  });

  it("gathers open and declined ones too, and checks their person without reading", async () => {
    const h = setup({ files: accepted(3) });
    await seed(h, "2026-12-10-open-one", { author: "erin-ng", title: "Open one", body: "# Open one\n\nrefunds\n" });
    await seed(h, "2026-12-11-open-two", { author: "sam-ortiz", title: "Open two" });
    await seed(h, "2026-12-12-draft-one", { author: "dana-reyes", title: "Draft one", submitted: false });
    await seed(h, "2026-12-09-turned-down", { author: "erin-ng", title: "Turned down" });
    h.as("dana-reyes");
    await decline(await read(h, "2026-12-09-turned-down"), "No", h.env());
    const find = createFinder();

    const all = await find(h.src, {});
    expect(all.items.map((item) => [item.id, item.state])).toEqual([
      ["2026-12-12-draft-one", "draft"],
      ["2026-12-11-open-two", "waiting"],
      ["2026-12-10-open-one", "waiting"],
      ["2026-12-09-turned-down", "declined"],
      ["2022-01-03-item-2", "accepted"],
      ["2022-01-02-item-1", "accepted"],
      ["2022-01-01-item-0", "accepted"],
    ]);
    expect(all.items[3]).toMatchObject({ title: "Turned down", who: "erin-ng" });

    h.world.requests.length = 0;
    const erins = await find(h.src, { person: "erin-ng", state: "declined" });
    expect(erins.items.map((item) => item.id)).toEqual(["2026-12-09-turned-down"]);
    expect(erins).toMatchObject({ looked: 1, of: 1 });

    const words = await find(h.src, { words: "refunds", state: "waiting" });
    expect(words.items.map((item) => item.id)).toEqual(["2026-12-10-open-one"]);
  });

  it("finds a declined one whose branch is still there as declined, for its author too", async () => {
    const h = setup();
    const id = "2026-12-09-turned-down";
    const number = await seed(h, id, { author: "erin-ng", title: "Turned down" });
    await updatePull(h.src, number!, { state: "closed" });
    h.as("erin-ng");
    expect((await createFinder()(h.src, {})).items.map((item) => [item.id, item.state])).toEqual([[id, "declined"]]);
  });

  it("does not call an item declined once its document is on main, whichever state is asked for", async () => {
    const h = setup({ files: accepted(1) });
    const id = "2026-12-09-second-try";
    await seed(h, id, { author: "erin-ng", title: "Second try" });
    h.as("dana-reyes");
    await decline(await read(h, id), "Not yet", h.env());
    h.repo.write(documentPathOf(id), writeIntent({ version: 1, title: "Second try", askedBy: "erin-ng", date: "2026-12-09", domains: [], body: "# Second try\n" }));
    const find = createFinder();

    expect((await find(h.src, { state: "declined" })).items).toEqual([]);
    expect((await find(h.src, { state: "accepted" })).items.map((item) => item.id)).toContain(id);
    expect((await find(h.src, {})).items.find((item) => item.id === id)?.state).toBe("accepted");
  });

  it("calls a branch whose document is already on main accepted, not a draft", async () => {
    const h = setup({ files: accepted(1) });
    const id = "2026-12-09-pushed-by-hand";
    await seed(h, id, { author: "dana-reyes", title: "Pushed by hand", submitted: false });
    h.repo.write(documentPathOf(id), h.repo.file(documentPathOf(id), branchOf(id))!);
    const find = createFinder();

    expect((await find(h.src, { state: "draft" })).items).toEqual([]);
    expect((await find(h.src, { state: "accepted" })).items.map((item) => item.id)).toContain(id);
    expect((await find(h.src, {})).items.find((item) => item.id === id)?.state).toBe("accepted");
    expect((await read(h, id)).state).toBe("accepted");
  });

  it("reads at most five pages of 100 closed pull requests", async () => {
    const h = setup();
    for (let i = 0; i < 520; i += 1) {
      const id = `2026-03-${String(1 + (i % 28)).padStart(2, "0")}-closed-${i}`;
      const number = await seed(h, id);
      await updatePull(h.src, number!, { state: "closed" });
      await deleteBranch(h.src, branchOf(id));
    }
    h.world.requests.length = 0;
    const found = await createFinder()(h.src, { state: "declined" });
    expect(operations(h, "Closed")).toHaveLength(5);
    expect(found).toMatchObject({ total: 500, of: 500, looked: 500 });
    expect(found.items).toHaveLength(10);
    expect(found.items.every((item) => item.state === "declined")).toBe(true);
  });
});

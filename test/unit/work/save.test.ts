import { describe, expect, it } from "vitest";
import { GitHubError } from "../../../src/github/client.js";
import { accept, decline, submit } from "../../../src/work/decide.js";
import type { ItemDetail } from "../../../src/work/item.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { readIntent } from "../../../src/work/intent.js";
import { saveWork, startWork } from "../../../src/work/save.js";
import { DAY, SOLO, read, setup, type Harness } from "./harness.js";

const ID = "2026-12-17-claim-status";
/** The top block as the agent is shown it, once for each time it copied it. */
const copies = (count: number): string => "---\nversion: 1\ntitle: Claim status\nasked_by: erin-ng\ndate: 2026-12-17\n---\n\n".repeat(count);

async function started(h: Harness, title = "Claim status", body = "Text\n") {
  const result = await startWork(h.src, { title, body }, DAY);
  if (!result.ok) throw new Error(result.text);
  return result.item;
}

describe("startWork", () => {
  it("branches from the main head and writes the document there", async () => {
    const h = setup();
    h.as("erin-ng");
    const mainHead = h.repo.head("main");
    const item = await started(h);
    expect(item.id).toBe(ID);
    expect(h.repo.branches().sort()).toEqual(["main", `work/${ID}`]);
    expect(h.repo.head("main")).toBe(mainHead);
    expect(h.repo.commitCount(branchOf(ID))).toBe(h.repo.commitCount("main") + 1);
    expect(readIntent(h.repo.file(documentPathOf(ID), branchOf(ID))!)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", date: "2026-12-17", body: "Text\n" });
    expect(item).toMatchObject({ state: "draft", author: "erin-ng" });
  });

  it("writes the top block once when the text it is given is the whole document", async () => {
    const h = setup();
    h.as("erin-ng");
    const whole = "---\nversion: 1\ntitle: Claim status\nasked_by: erin-ng\ndate: 2026-12-17\n---\n\n# Claim status\n\nText\n";
    const item = await started(h, "Claim status", whole);
    const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
    expect(text.match(/^---$/gm)).toHaveLength(2);
    expect(text.match(/^version: /gm)).toHaveLength(1);
    expect(readIntent(text)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", body: "# Claim status\n\nText\n" });
    expect(item.intent.body).toBe("# Claim status\n\nText\n");
  });

  it.each([2, 3])("writes no top block of the text's own when it opens with %i of them", async (count) => {
    const h = setup();
    h.as("erin-ng");
    await started(h, "Claim status", `${copies(count)}# Claim status\n\nText\n`);
    const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
    expect(text.match(/^version: /gm)).toHaveLength(1);
    expect(readIntent(text)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", body: "# Claim status\n\nText\n" });
  });

  it("numbers a name that is taken: by a branch, a folder on main or a declined pull request", async () => {
    const h = setup();
    h.as("erin-ng");
    expect((await started(h)).id).toBe(ID);
    expect((await started(h)).id).toBe(`${ID}-2`);

    h.repo.write(documentPathOf(`${ID}-3`), "# Claim status\n");
    expect((await started(h)).id).toBe(`${ID}-4`);

    const second = await read(h, `${ID}-2`);
    await submit(second, h.env());
    h.as("dana-reyes");
    expect((await decline(await read(h, `${ID}-2`), "No", h.env())).ok).toBe(true);
    h.as("erin-ng");
    const again = await started(h);
    expect(again.id).toBe(`${ID}-5`);
    expect(again.state).toBe("draft");
    expect((await read(h, `${ID}-2`)).state).toBe("declined");
  });

  it("a declined idea started again the same day does not read as declined", async () => {
    const h = setup();
    h.as("erin-ng");
    await submit(await started(h), h.env());
    h.as("dana-reyes");
    await decline(await read(h, ID), "Not now", h.env());
    h.as("erin-ng");
    const again = await started(h);
    expect(again.id).toBe(`${ID}-2`);
    expect(again.state).toBe("draft");
    expect(again.pull).toBeUndefined();
  });

  it("shortens a title to words, however odd", async () => {
    const h = setup();
    h.as("erin-ng");
    expect((await started(h, "  \u00c9tat des r\u00e9clamations!  ")).id).toBe("2026-12-17-etat-des-reclamations");
    const nothing = await started(h, "???");
    expect(nothing.id).toBe("2026-12-17-intent");
    expect(nothing.title).toBe("???");
  });

  it("removes the new branch again when the document can't be written", async () => {
    const h = setup();
    h.as("erin-ng");
    const refusing = { ...h.src, fetch: (url: string, init: Parameters<typeof h.world.fetch>[1]) => (init.method === "PUT" && url.includes("/contents/") ? Promise.resolve(new Response('{"message":"no"}', { status: 422 })) : h.world.fetch(url, init)) };
    expect(await startWork(refusing, { title: "Claim status", body: "x" }, DAY)).toMatchObject({ ok: false });
    expect(h.repo.branches()).toEqual(["main"]);

    const failing = { ...h.src, fetch: (url: string, init: Parameters<typeof h.world.fetch>[1]) => (init.method === "PUT" && url.includes("/contents/") ? Promise.resolve(new Response("{}", { status: 500 })) : h.world.fetch(url, init)) };
    await expect(startWork(failing, { title: "Claim status", body: "x" }, DAY)).rejects.toBeInstanceOf(GitHubError);
    expect(h.repo.branches()).toEqual(["main"]);
  });

  it("starts nothing without a title, without write access or in an empty repo", async () => {
    const h = setup();
    h.as("erin-ng");
    expect(await startWork(h.src, { title: " \u200b ", body: "x" }, DAY)).toMatchObject({ ok: false });
    h.repo.access["visitor"] = "read";
    h.as("visitor");
    expect(await startWork(h.src, { title: "Claim status", body: "x" }, DAY)).toMatchObject({ ok: false });
    h.world.addRepo("Acme/empty", { access: { "erin-ng": "write" } });
    h.as("erin-ng");
    expect(await startWork({ ...h.src, repo: "Acme/empty" }, { title: "Claim status", body: "x" }, DAY)).toMatchObject({ ok: false });
    expect(h.repo.branches()).toEqual(["main"]);
  });
});

describe("saveWork", () => {
  it("keeps who asked, when, and facts it does not know, and makes the pull request's title follow", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    h.repo.write(documentPathOf(ID), draft.text.replace("---\nversion", "---\nreviewer: sam-ortiz\nversion"), branchOf(ID));
    await submit(await read(h, ID), h.env());
    const waiting = await read(h, ID);
    const saved = await saveWork(h.src, { id: ID, blob: waiting.blob }, { title: "Claim status, revised", body: "New text\n", domains: ["claims"] });
    if (!saved.ok) throw new Error(saved.text);
    const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
    expect(text).toContain("reviewer: sam-ortiz");
    expect(text).toContain("asked_by: erin-ng");
    expect(readIntent(text)).toMatchObject({ title: "Claim status, revised", askedBy: "erin-ng", date: "2026-12-17", domains: ["claims"], body: "New text\n" });
    expect(h.repo.pulls[0]!.title).toBe("Claim status, revised");
    expect(saved.item.title).toBe("Claim status, revised");
    expect(saved.item.id).toBe(ID);
  });

  it("writes the top block once when the text it is given is the whole document, and keeps the team's own entries once", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    h.repo.write(documentPathOf(ID), draft.text.replace("---\nversion", "---\ntested_by: the QA team\nversion"), branchOf(ID));
    await submit(await read(h, ID), h.env());
    const waiting = await read(h, ID);
    const whole = `${waiting.text.split("\n---\n")[0]}\n---\n\n# Claim status\n\nNew text\n`;
    expect(whole.match(/^tested_by: /gm)).toHaveLength(1);
    const saved = await saveWork(h.src, { id: ID, blob: waiting.blob }, { title: "Claim status", body: whole });
    if (!saved.ok) throw new Error(saved.text);
    const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
    expect(text.match(/^version: /gm)).toHaveLength(1);
    expect(text.match(/^tested_by: /gm)).toHaveLength(1);
    expect(readIntent(text)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", date: "2026-12-17", body: "# Claim status\n\nNew text\n" });
    expect(saved.item.intent.body).toBe("# Claim status\n\nNew text\n");
  });

  it.each([2, 3])("writes no top block of the text's own when it opens with %i of them", async (count) => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    const saved = await saveWork(h.src, { id: ID, blob: draft.blob }, { title: "Claim status", body: `${copies(count)}# Claim status\n\nNew text\n` });
    if (!saved.ok) throw new Error(saved.text);
    const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
    expect(text.match(/^version: /gm)).toHaveLength(1);
    expect(readIntent(text)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", body: "# Claim status\n\nNew text\n" });
  });

  it("heals a document that already holds its top block twice, whether the agent saves it whole or as the text it reads", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    for (const asBody of [(doc: ItemDetail) => doc.text, (doc: ItemDetail) => doc.intent.body]) {
      h.repo.write(documentPathOf(ID), `${draft.text.split("\n---\n")[0]}\n---\n\n${copies(1)}# Claim status\n\nText\n`, branchOf(ID));
      const doubled = await read(h, ID);
      expect(doubled.text.match(/^version: /gm)).toHaveLength(2);
      const saved = await saveWork(h.src, { id: ID, blob: doubled.blob }, { title: "Claim status", body: asBody(doubled) });
      if (!saved.ok) throw new Error(saved.text);
      const text = h.repo.file(documentPathOf(ID), branchOf(ID))!;
      expect(text.match(/^version: /gm)).toHaveLength(1);
      expect(readIntent(text)).toMatchObject({ title: "Claim status", askedBy: "erin-ng", date: "2026-12-17", body: "# Claim status\n\nText\n" });
    }
  });

  it("says so when someone else's save comes right after it", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = { title: "Claim status", body: "Mine\n" };
    /** GitHub, where someone saves another text as soon as ours is in. */
    const overtaken = { ...h.src, fetch: (async (url, init) => {
      const reply = await h.world.fetch(url, init);
      if (init.method === "PUT") h.repo.write(documentPathOf(ID), "# Theirs\n", branchOf(ID));
      return reply;
    }) as typeof h.src.fetch };
    const started = await startWork(overtaken, draft, DAY);
    expect(started).toMatchObject({ ok: true, overtaken: true, item: { text: "# Theirs\n" } });
    const { blob } = await read(h, ID);
    expect(await saveWork(overtaken, { id: ID, blob }, draft)).toMatchObject({ ok: true, overtaken: true, item: { text: "# Theirs\n" } });
    const saved = await saveWork(h.src, { id: ID, blob }, draft);
    expect(saved).toMatchObject({ ok: true, item: { intent: { body: "Mine\n" } } });
    expect(saved).not.toHaveProperty("overtaken");
  });

  it("writes nothing when nothing changed", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    const commits = h.repo.commitCount(branchOf(ID));
    const same = await saveWork(h.src, { id: ID, blob: draft.blob }, { title: draft.intent.title, body: draft.intent.body });
    expect(same.ok).toBe(true);
    expect(h.repo.commitCount(branchOf(ID))).toBe(commits);
  });

  it("isn't saved once accepted or declined, and says it can be edited on GitHub", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const draft = await started(h);
    await accept(draft, h.env());
    const accepted = await read(h, ID);
    const result = await saveWork(h.src, { id: ID, blob: accepted.blob }, { title: "Claim status", body: "Changed\n" });
    expect(result).toMatchObject({ ok: false, text: expect.stringContaining("edited on GitHub") });
    expect(result).not.toHaveProperty("newer");
    expect(h.repo.file(documentPathOf(ID), "main")).not.toContain("Changed");
  });

  it("is gone when the item is", async () => {
    const h = setup();
    expect(await saveWork(h.src, { id: ID, blob: "x" }, { title: "T", body: "" })).toMatchObject({ ok: false });
  });

  it("refuses a blank title", async () => {
    const h = setup();
    h.as("erin-ng");
    const draft = await started(h);
    expect(await saveWork(h.src, { id: ID, blob: draft.blob }, { title: "  ", body: "x" })).toMatchObject({ ok: false });
  });
});

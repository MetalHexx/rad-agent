import { describe, expect, it } from "vitest";
import { createBranch } from "../../../src/github/files.js";
import { commentOnPull, deleteBranch, mergePull, openPull, updatePull } from "../../../src/github/pulls.js";
import { sendBack } from "../../../src/work/decide.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { actionsFor, fetchItem, straysOf, type ActionId, type ItemDetail } from "../../../src/work/item.js";
import type { WorkState } from "../../../src/work/state.js";
import { read, seed, setup } from "./harness.js";

const ID = "2026-12-17-claim-status";

describe("fetchItem", () => {
  it("is nothing when GitHub holds nothing, or the id is not an id", async () => {
    const h = setup();
    expect(await fetchItem(h.src, ID)).toBeUndefined();
    expect(await fetchItem(h.src, "../../etc")).toBeUndefined();
    expect(h.world.requests.filter((r) => r.operation === "Item")).toHaveLength(1);
  });

  it("reads a draft: a branch and nothing else", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status", up: false });
    h.as("erin-ng");
    const item = await read(h, ID);
    expect(item).toMatchObject({ id: ID, title: "Claim status", author: "erin-ng", state: "draft", comments: 0, revised: false, needsApproval: false, strays: true, mergeMethod: "squash" });
    expect(item.pull).toBeUndefined();
    expect(item.head).toBe(h.repo.head(branchOf(ID)));
    expect(item.url).toBe(`https://github.com/Acme/team/blob/work/${ID}/${documentPathOf(ID)}`);
    expect(item.intent).toMatchObject({ title: "Claim status", askedBy: "erin-ng", date: "2026-12-17" });
    expect(item.team).toMatchObject({ login: "erin-ng", productOwner: false, mainBranch: "main" });
  });

  it("is an item when only a declined pull request is left of it", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    const text = h.repo.file(documentPathOf(ID), branchOf(ID));
    await updatePull(h.src, 1, { state: "closed" });
    await deleteBranch(h.src, branchOf(ID));
    expect(h.repo.branches()).toEqual(["main"]);
    const declined = await fetchItem(h.src, ID);
    expect(declined).toMatchObject({ state: "declined", pull: 1, text, title: "Claim status" });
    expect(declined).not.toHaveProperty("unreadable");
  });

  it("prefers squash, then merge, then rebase", async () => {
    const h = setup();
    await seed(h, ID, { up: false });
    h.repo.allow = { squash: false, merge: true, rebase: true };
    expect((await read(h, ID)).mergeMethod).toBe("merge");
    h.repo.allow = { squash: false, merge: false, rebase: true };
    expect((await read(h, ID)).mergeMethod).toBe("rebase");
  });

  it("ignores pull requests from a fork, from another kind of branch and into another branch", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.repo.pulls[0]!.fork = true;
    expect(await read(h, ID)).toMatchObject({ state: "draft" });

    const other = setup();
    await seed(other, ID, { up: false });
    await createBranch(other.src, "develop", "main");
    other.repo.write("x.txt", "x", "develop");
    other.as("erin-ng");
    await openPull(other.src, { title: "Into develop", body: "", head: branchOf(ID), base: "develop" });
    expect(await read(other, ID)).toMatchObject({ state: "draft" });
    expect(other.world.unexpected).toEqual([]);
  });

  it("shows someone for an author GitHub no longer knows", async () => {
    const h = setup();
    await seed(h, ID);
    h.repo.pulls[0]!.ghost = true;
    h.as("dana-reyes");
    const item = await read(h, ID);
    expect(item.author).toBe("someone");
    expect(item.trail[0]).toMatchObject({ who: "someone", what: "asked" });
    expect(actionsFor(item)).toContain("send-back");
  });

  it("is unreadable, never an error, when the document is too large for GitHub to send", async () => {
    const h = setup();
    await seed(h, ID);
    h.repo.truncated.add(documentPathOf(ID));
    h.as("dana-reyes");
    const item = await read(h, ID);
    expect(item).toMatchObject({ unreadable: true, text: "", state: "waiting" });
    expect(item.url).toContain("/pull/1");
    expect(actionsFor(item)).toEqual(["github", "close"]);
  });

  it("falls back to the pull request's title when the document has none", async () => {
    const h = setup();
    await seed(h, ID, { title: "Has a title", body: "no heading\n" });
    h.repo.write(documentPathOf(ID), "just words\n", branchOf(ID));
    expect((await read(h, ID)).title).toBe("Has a title");
  });

  it("tells the story in order", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.as("dana-reyes");
    await sendBack(await read(h, ID), ["One"], h.env());
    h.as("erin-ng");
    await commentOnPull(h.src, 1, "Thanks, working on it");
    const item = await read(h, ID);
    expect(item.trail.map((row) => [row.who, row.what])).toEqual([["erin-ng", "asked"], ["dana-reyes", "sent back"], ["erin-ng", "commented"]]);
    expect(item.trail[1]!.text).toBe("1. One");
  });

  it("knows a merge done on GitHub by someone who is not a product owner", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.as("erin-ng");
    const item = await read(h, ID);
    expect(await mergePull(h.src, 1, "squash", item.head!)).toEqual({ ok: true });
    const merged = await read(h, ID);
    expect(merged).toMatchObject({ state: "accepted", decided: { by: "erin-ng", productOwner: false } });
    expect(merged.trail.at(-1)).toMatchObject({ who: "erin-ng", what: "accepted" });
  });
});

describe("what GitHub leaves out or fills in oddly", () => {
  type Answer = { data?: { repository?: { pullRequests?: { nodes: Array<{ reviewRequests: { nodes: unknown[] } }> } } } };

  it("skips a team that was asked to review, and a node GitHub could not show", async () => {
    const h = setup();
    await seed(h, ID);
    h.repo.pulls[0]!.requested = ["dana-reyes"];
    const odd = {
      ...h.src,
      fetch: async (url: string, init: Parameters<typeof h.world.fetch>[1]) => {
        const response = await h.world.fetch(url, init);
        if (!url.endsWith("/graphql")) return response;
        const answer = (await response.json()) as Answer;
        answer.data?.repository?.pullRequests?.nodes[0]?.reviewRequests.nodes.push({ requestedReviewer: {} }, null);
        return new Response(JSON.stringify(answer), { status: 200 });
      },
    };
    const item = await fetchItem(odd, ID);
    expect(item).toMatchObject({ state: "waiting", pull: 1 });
  });

  it("is a bad answer, not a guess, when the shape is wrong", async () => {
    const h = setup();
    await seed(h, ID);
    const wrong = { ...h.src, fetch: async () => new Response(JSON.stringify({ data: { viewer: { login: "x" }, repository: { pullRequests: { nodes: [{ number: "one" }] } } } }), { status: 200 }) };
    await expect(fetchItem(wrong, ID)).rejects.toMatchObject({ kind: "bad-response" });
  });
});

describe("straysOf", () => {
  const folder = `work/2026/${ID}/`;
  const file = (path: string, changeType = "ADDED") => ({ path, changeType });
  const table: Array<[string, Parameters<typeof straysOf>[0], boolean]> = [
    ["no pull request", undefined, true],
    ["no files listed yet", { changedFiles: 1, files: [] }, true],
    ["only its own document", { changedFiles: 1, files: [file(`${folder}intent.md`)] }, false],
    ["its own folder, edited and deleted", { changedFiles: 2, files: [file(`${folder}intent.md`, "MODIFIED"), file(`${folder}old.md`, "DELETED")] }, false],
    ["fewer files listed than changed", { changedFiles: 21, files: [file(`${folder}intent.md`)] }, true],
    ["another folder", { changedFiles: 2, files: [file(`${folder}intent.md`), file("team/team.yml", "MODIFIED")] }, true],
    ["a folder that only starts like its own", { changedFiles: 1, files: [file(`work/2026/${ID}-2/intent.md`)] }, true],
    ["a rename, which names only its new path", { changedFiles: 1, files: [file(`${folder}intent.md`, "RENAMED")] }, true],
    ["a copy", { changedFiles: 1, files: [file(`${folder}intent.md`, "COPIED")] }, true],
  ];
  for (const [name, pull, expected] of table) it(`${name}: ${expected ? "strays" : "does not"}`, () => expect(straysOf(pull, ID)).toBe(expected));
});

describe("actionsFor", () => {
  function item(o: { state: WorkState; owner: boolean; mine: boolean; revised?: boolean; unreadable?: boolean }): ItemDetail {
    return {
      state: o.state,
      author: o.mine ? "me" : "them",
      revised: o.revised ?? false,
      team: { login: "me", productOwner: o.owner },
      ...(o.unreadable ? { unreadable: true } : {}),
    } as ItemDetail;
  }
  const tail: ActionId[] = ["github", "close"];
  const cases: Array<[string, Parameters<typeof item>[0], ActionId[]]> = [
    ["a product owner's own draft", { state: "draft", owner: true, mine: true }, ["accept", "revise", ...tail]],
    ["anyone else's own draft", { state: "draft", owner: false, mine: true }, ["put-up", "revise", ...tail]],
    ["a draft of someone else's, to an owner", { state: "draft", owner: true, mine: false }, ["ask", "revise", ...tail]],
    ["a draft of someone else's, to anyone", { state: "draft", owner: false, mine: false }, ["ask", "revise", ...tail]],
    ["waiting, to an owner", { state: "waiting", owner: true, mine: false }, ["accept", "send-back", "ask", "decline", ...tail]],
    ["waiting, an owner's own", { state: "waiting", owner: true, mine: true }, ["accept", "ask", "decline", ...tail]],
    ["waiting, to anyone else", { state: "waiting", owner: false, mine: false }, ["ask", ...tail]],
    ["waiting, their own, to anyone else", { state: "waiting", owner: false, mine: true }, ["ask", ...tail]],
    ["sent back, to an owner", { state: "sent-back", owner: true, mine: false }, ["revise", "ask", "decline", ...tail]],
    ["sent back, to anyone else", { state: "sent-back", owner: false, mine: true }, ["revise", "ask", ...tail]],
    ["sent back and revised, to an owner", { state: "sent-back", owner: true, mine: false, revised: true }, ["put-up", "revise", "ask", "decline", ...tail]],
    ["sent back and revised, to anyone else", { state: "sent-back", owner: false, mine: true, revised: true }, ["put-up", "revise", "ask", ...tail]],
    ["accepted", { state: "accepted", owner: true, mine: false }, ["ask", ...tail]],
    ["declined", { state: "declined", owner: false, mine: true }, ["ask", ...tail]],
    ["one that cannot be read", { state: "waiting", owner: true, mine: false, unreadable: true }, tail],
  ];
  for (const [name, o, expected] of cases) it(name, () => expect(actionsFor(item(o))).toEqual(expected));

  it("compares names whatever the case", () => {
    const own = { ...item({ state: "draft", owner: false, mine: false }), author: "ME" } as ItemDetail;
    expect(actionsFor(own)[0]).toBe("put-up");
  });
});

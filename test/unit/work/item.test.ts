import { describe, expect, it } from "vitest";
import type { GitHubSource } from "../../../src/github/client.js";
import { createBranch } from "../../../src/github/files.js";
import { deleteBranch, mergePull, openPull, requestReviews, submitReview, updatePull } from "../../../src/github/pulls.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { actionsFor, fetchItem, nextFor, nextOnceRevised, straysOf, type ActionId, type ItemDetail } from "../../../src/work/item.js";
import type { WorkState } from "../../../src/work/state.js";
import { read, seed, setup, type Harness } from "./harness.js";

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
    await seed(h, ID, { title: "Claim status", submitted: false });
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
    await seed(h, ID, { submitted: false });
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
    await seed(other, ID, { submitted: false });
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
    expect(item.history[0]).toMatchObject({ who: "someone", what: "submitted" });
    expect(actionsFor(item)).toContain("request-changes");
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

  it("knows a merge done on GitHub by someone who is not a product owner", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.as("erin-ng");
    const item = await read(h, ID);
    expect(await mergePull(h.src, 1, "squash", item.head!)).toEqual({ ok: true });
    const merged = await read(h, ID);
    expect(merged).toMatchObject({ state: "accepted", decided: { by: "erin-ng", productOwner: false } });
    expect(merged.history.at(-1)).toMatchObject({ who: "erin-ng", what: "accepted" });
  });
});

describe("the item's page on GitHub", () => {
  it("is the pull request while people decide on it and once it is declined, and the document once it is accepted", async () => {
    const pull = "https://github.com/Acme/team/pull/1";
    const h = setup();
    await seed(h, ID);
    expect((await read(h, ID)).url).toBe(pull);
    await updatePull(h.src, 1, { state: "closed" });
    expect((await read(h, ID)).url).toBe(pull);

    const accepted = setup();
    await seed(accepted, ID);
    await mergePull(accepted.src, 1, "squash", (await read(accepted, ID)).head!);
    // Its branch is still there: what was accepted is the document on the main branch.
    expect(accepted.repo.branches()).toContain(branchOf(ID));
    expect(await read(accepted, ID)).toMatchObject({ state: "accepted", url: `https://github.com/Acme/team/blob/main/${documentPathOf(ID)}` });
  });

  it("is still the pull request of an accepted item whose document has gone from the main branch", async () => {
    const h = setup();
    await seed(h, ID);
    h.repo.pulls[0]!.merged = true;
    expect(await read(h, ID)).toMatchObject({ state: "accepted", url: "https://github.com/Acme/team/pull/1" });
  });
});

describe("the changes that were requested", () => {
  /** Erin's intent, which each of `by` requested changes on, in turn. */
  async function changesRequestedBy(...by: string[]) {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    const { head } = await read(h, ID);
    for (const login of by) {
      h.as(login);
      await submitReview(h.src, 1, { event: "REQUEST_CHANGES", body: `From ${login}`, commit: head! });
    }
    h.as("erin-ng");
    return h;
  }

  it("are still known, with the text they were about, once it was submitted again", async () => {
    const h = await changesRequestedBy("dana-reyes");
    const then = await read(h, ID);
    expect(then).toMatchObject({ state: "needs-revision", requestedBy: "dana-reyes", waitingOn: [], standing: ["dana-reyes"], revised: false });
    h.repo.write(documentPathOf(ID), `${then.text}\nMore.\n`, branchOf(ID));
    await requestReviews(h.src, 1, ["dana-reyes"]);

    const now = await read(h, ID);
    expect(now).toMatchObject({ state: "waiting", waitingOn: ["dana-reyes"], standing: [], requestedChanges: { by: "dana-reyes", text: "From dana-reyes" }, revised: true, before: then.text });
    expect(now).not.toHaveProperty("requestedBy");
    expect(actionsFor(now)).toEqual(["ask", "github", "close"]);
  });

  it("are not called revised when it was submitted again as it was", async () => {
    const h = await changesRequestedBy("dana-reyes");
    await requestReviews(h.src, 1, ["dana-reyes"]);
    const now = await read(h, ID);
    expect(now).toMatchObject({ state: "waiting", requestedChanges: { by: "dana-reyes" }, revised: false });
    expect(now).not.toHaveProperty("before");
  });

  it("are the ones that still stand, even when someone asked again requested theirs later", async () => {
    const h = await changesRequestedBy("dana-reyes", "sam-ortiz");
    expect((await read(h, ID)).requestedChanges?.by).toBe("sam-ortiz");
    await requestReviews(h.src, 1, ["sam-ortiz"]);
    expect(await read(h, ID)).toMatchObject({ state: "needs-revision", requestedBy: "dana-reyes", requestedChanges: { by: "dana-reyes" } });
    await requestReviews(h.src, 1, ["dana-reyes"]);
    expect(await read(h, ID)).toMatchObject({ state: "waiting", requestedChanges: { by: "sam-ortiz" } });
  });

  it("are settled by that person's approval, and gone once it is decided", async () => {
    const approved = await changesRequestedBy("dana-reyes");
    approved.as("dana-reyes");
    await submitReview(approved.src, 1, { event: "APPROVE", commit: (await read(approved, ID)).head! });
    expect(await read(approved, ID)).toMatchObject({ state: "waiting", revised: false });
    expect(await read(approved, ID)).not.toHaveProperty("requestedChanges");

    const declined = await changesRequestedBy("dana-reyes");
    await updatePull(declined.src, 1, { state: "closed" });
    expect(await read(declined, ID)).toMatchObject({ state: "declined", standing: [] });
    expect(await read(declined, ID)).not.toHaveProperty("requestedChanges");
  });
});

describe("what GitHub leaves out or fills in oddly", () => {
  type Pull = { reviewRequests: { nodes: unknown[] }; asks: { nodes: unknown[] }; commits: { nodes: Array<{ commit: { committedDate: string } }> } };
  type Answer = { data?: { repository?: { pullRequests?: { nodes: Pull[] } } } };

  /** The source, with the item's pull request passed through `change` first. */
  const changing = (h: Harness, change: (pull: Pull) => void): GitHubSource => ({
    ...h.src,
    fetch: async (url, init) => {
      const response = await h.world.fetch(url, init);
      if (!url.endsWith("/graphql")) return response;
      const answer = (await response.json()) as Answer;
      const pull = answer.data?.repository?.pullRequests?.nodes[0];
      if (pull !== undefined) change(pull);
      return new Response(JSON.stringify(answer), { status: 200 });
    },
  });

  it("skips a team that was asked to review, and a node GitHub could not show", async () => {
    const h = setup();
    await seed(h, ID);
    h.repo.pulls[0]!.requested = ["dana-reyes"];
    const item = await fetchItem(changing(h, (pull) => void pull.reviewRequests.nodes.push({ requestedReviewer: {} }, null)), ID);
    expect(item).toMatchObject({ state: "waiting", pull: 1 });
  });

  it("leaves a request to a team out of the history, and calls a deleted account someone", async () => {
    const h = setup();
    await seed(h, ID);
    const when = "2030-01-01T00:00:00Z";
    const asked = (actor: unknown, requestedReviewer: unknown) => ({ createdAt: when, actor, requestedReviewer });
    const odd = changing(h, (pull) => {
      pull.asks.nodes.push(asked({ login: "dana-reyes" }, {}), asked(null, null), null);
      pull.commits.nodes.push({ commit: { committedDate: "2030-01-02T00:00:00Z", parents: { totalCount: 1 }, author: { user: null } } } as Pull["commits"]["nodes"][number]);
    });
    expect((await fetchItem(odd, ID))!.history.slice(1)).toEqual([
      { who: "someone", at: when, what: "asked to look", asked: ["someone"] },
      { who: "someone", at: "2030-01-02T00:00:00Z", what: "revised" },
    ]);
  });

  it("is a bad answer when a commit does not say how many parents it has", async () => {
    const h = setup();
    await seed(h, ID);
    const odd = changing(h, (pull) => void (pull.commits.nodes = [{ commit: { committedDate: "2030-01-02T00:00:00Z" } }]));
    await expect(fetchItem(odd, ID)).rejects.toMatchObject({ kind: "bad-response" });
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

/** Just what the actions depend on. */
function item(o: { state: WorkState; owner: boolean; mine: boolean; revised?: boolean; unreadable?: boolean }): ItemDetail {
  return {
    state: o.state,
    author: o.mine ? "me" : "them",
    revised: o.revised ?? false,
    team: { login: "me", productOwner: o.owner },
    ...(o.unreadable ? { unreadable: true } : {}),
  } as ItemDetail;
}

describe("actionsFor", () => {
  const tail: ActionId[] = ["github", "close"];
  const cases: Array<[string, Parameters<typeof item>[0], ActionId[]]> = [
    ["a product owner's own draft", { state: "draft", owner: true, mine: true }, ["accept", "revise", ...tail]],
    ["anyone else's own draft", { state: "draft", owner: false, mine: true }, ["submit", "revise", ...tail]],
    ["a draft of someone else's, to an owner", { state: "draft", owner: true, mine: false }, ["ask", "revise", ...tail]],
    ["a draft of someone else's, to anyone", { state: "draft", owner: false, mine: false }, ["ask", "revise", ...tail]],
    ["waiting, to an owner", { state: "waiting", owner: true, mine: false }, ["accept", "request-changes", "ask", "decline", ...tail]],
    ["waiting, an owner's own", { state: "waiting", owner: true, mine: true }, ["accept", "ask", "decline", ...tail]],
    ["waiting, to anyone else", { state: "waiting", owner: false, mine: false }, ["ask", ...tail]],
    ["waiting, their own, to anyone else", { state: "waiting", owner: false, mine: true }, ["ask", ...tail]],
    ["needing revision, to an owner", { state: "needs-revision", owner: true, mine: false }, ["revise", "ask", "decline", ...tail]],
    ["needing revision, to anyone else", { state: "needs-revision", owner: false, mine: true }, ["revise", "ask", ...tail]],
    ["revised, to an owner", { state: "needs-revision", owner: true, mine: false, revised: true }, ["submit", "revise", "ask", "decline", ...tail]],
    ["revised, to anyone else", { state: "needs-revision", owner: false, mine: true, revised: true }, ["submit", "revise", "ask", ...tail]],
    ["accepted", { state: "accepted", owner: true, mine: false }, ["ask", ...tail]],
    ["declined", { state: "declined", owner: false, mine: true }, ["ask", ...tail]],
    ["one that cannot be read", { state: "waiting", owner: true, mine: false, unreadable: true }, tail],
  ];
  for (const [name, o, expected] of cases) it(name, () => expect(actionsFor(item(o))).toEqual(expected));

  it("compares names whatever the case", () => {
    const own = { ...item({ state: "draft", owner: false, mine: false }), author: "ME" } as ItemDetail;
    expect(actionsFor(own)[0]).toBe("submit");
  });
});

describe("nextOnceRevised", () => {
  it.each([
    ["their own draft", { state: "draft", owner: false, mine: true }, "submit"],
    ["a product owner's own draft", { state: "draft", owner: true, mine: true }, "accept"],
    ["someone else's draft", { state: "draft", owner: false, mine: false }, undefined],
    ["one that needs revision and isn't revised yet", { state: "needs-revision", owner: false, mine: true }, "submit"],
  ] as const)("for %s", (_name, o, expected) => expect(nextOnceRevised(item(o))).toBe(expected));

  it("is not there yet while it still has to be revised", () => {
    expect(nextFor(item({ state: "needs-revision", owner: false, mine: true }))).toBeUndefined();
    expect(nextFor(item({ state: "needs-revision", owner: false, mine: true, revised: true }))).toBe("submit");
  });
});

import { describe, expect, it } from "vitest";
import { GitHubError, type GitHubSource } from "../../../src/github/client.js";
import { createBranch } from "../../../src/github/files.js";
import { commentOnPull, updatePull } from "../../../src/github/pulls.js";
import { requestChanges, submit } from "../../../src/work/decide.js";
import { fetchBoard } from "../../../src/work/board.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { actionsFor } from "../../../src/work/item.js";
import { BOARD_PULLS, ITEM } from "../../../src/work/queries.js";
import { startWork } from "../../../src/work/save.js";
import { DAY, REPO, read, seed, setup } from "./harness.js";

const operations = (h: ReturnType<typeof setup>) => h.world.requests.filter((r) => r.operation !== undefined).map((r) => r.operation);

/** The source, with each GraphQL answer's `data.repository` passed through `change` first. */
const changing = (h: ReturnType<typeof setup>, change: (repository: Record<string, any>) => void): GitHubSource => ({
  ...h.src,
  fetch: async (url, init) => {
    const reply = await h.world.fetch(url, init);
    const body = (await reply.json()) as { data?: { repository?: Record<string, any> | null } };
    if (body.data?.repository) change(body.data.repository);
    return new Response(JSON.stringify(body), { status: reply.status, headers: { "content-type": "application/json" } });
  },
});

describe("fetchBoard", () => {
  it("reads an open pull request from the answer the Board asks for, which has the count of its comments and not the comments", async () => {
    const h = setup();
    const number = await seed(h, "2026-12-10-first", { author: "erin-ng" });
    await commentOnPull(h.src, number!, "Which claims?");
    h.world.requests.length = 0;

    const board = await fetchBoard(h.src, { drafts: false });
    expect(board.waitingForMe).toEqual([expect.objectContaining({ id: "2026-12-10-first", state: "waiting", pull: number, comments: 1 })]);
    expect(operations(h)).toEqual(["Board"]);
  });

  it("still refuses a pull request whose comment list is there but not a list", async () => {
    const h = setup();
    await seed(h, "2026-12-10-first", { author: "erin-ng" });
    const notAList = changing(h, (repository) => void (repository.pullRequests.nodes[0].comments.nodes = "none"));
    const error = await fetchBoard(notAList, { drafts: false }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).toMatchObject({ kind: "bad-response" });

    const notComments = changing(h, (repository) => void (repository.pullRequests.nodes[0].comments.nodes = ["a comment"]));
    await expect(fetchBoard(notComments, { drafts: false })).rejects.toMatchObject({ kind: "bad-response" });
  });

  it("does not list a declined intent whose branch is still there", async () => {
    const h = setup();
    const number = await seed(h, "2026-12-10-first", { author: "erin-ng" });
    h.as("dana-reyes");
    await updatePull(h.src, number!, { state: "closed" });
    h.as("erin-ng");
    expect(h.repo.branches()).toContain("work/2026-12-10-first");
    expect(await fetchBoard(h.src)).toMatchObject({ waitingForMe: [], active: [], more: 0 });
  });

  it.each(["reviews(last: ", "asks: timelineItems(last: "])("reads as many %s... as one item does, so a list and an item cannot disagree on the state", (list) => {
    const window = (query: string): string => query.slice(query.indexOf(list) + list.length).split(/\D/)[0]!;
    expect(window(BOARD_PULLS)).toMatch(/^\d+$/);
    expect(window(BOARD_PULLS)).toBe(window(ITEM));
  });

  it("keeps one that was submitted again with the product owner who then only asks a question", async () => {
    const h = setup();
    const id = "2026-12-10-first";
    const number = await seed(h, id, { author: "erin-ng" });
    h.as("dana-reyes");
    await requestChanges(await read(h, id), ["Be clearer"], h.env());
    h.repo.write(documentPathOf(id), "# First, and clearer\n", branchOf(id));
    h.as("erin-ng");
    expect((await submit(await read(h, id), h.env())).ok).toBe(true);
    h.as("dana-reyes");
    expect(h.world.handle("POST", `/repos/${REPO}/pulls/${number}/reviews`, { event: "COMMENT", body: "Which claims?" }).status).toBe(200);

    const item = await read(h, id);
    expect(item).toMatchObject({ state: "waiting", standing: [], requestedChanges: { by: "dana-reyes" } });
    expect(actionsFor(item)).toContain("accept");
    expect((await fetchBoard(h.src)).waitingForMe).toEqual([expect.objectContaining({ id, state: "waiting" })]);
    h.as("erin-ng");
    expect((await fetchBoard(h.src)).waitingForMe).toEqual([]);
  });

  it("shows an owner everything waiting, oldest first, and the rest as active, newest change first", async () => {
    const h = setup();
    await seed(h, "2026-12-10-first", { author: "erin-ng" });
    await seed(h, "2026-12-11-second", { author: "sam-ortiz" });
    await seed(h, "2026-12-12-third", { author: "erin-ng" });
    h.as("dana-reyes");
    await requestChanges(await read(h, "2026-12-12-third"), ["Be clearer"], h.env());
    await seed(h, "2026-12-13-dana-draft", { author: "dana-reyes", submitted: false });
    await seed(h, "2026-12-14-erin-draft", { author: "erin-ng", submitted: false });

    const board = await fetchBoard(h.src);
    expect(board.team).toMatchObject({ login: "dana-reyes", productOwner: true });
    expect(board.waitingForMe.map((item) => [item.id, item.state])).toEqual([["2026-12-10-first", "waiting"], ["2026-12-11-second", "waiting"]]);
    expect(board.active.map((item) => [item.id, item.state])).toEqual([["2026-12-13-dana-draft", "draft"], ["2026-12-12-third", "needs-revision"]]);
    expect(board.more).toBe(0);
    expect(board.waitingForMe[0]).toMatchObject({ title: "2026-12-10-first", author: "erin-ng", pull: 1, comments: 0, waitingOn: ["dana-reyes", "sam-ortiz"] });
    expect(board.waitingForMe[1]).toMatchObject({ author: "sam-ortiz", waitingOn: ["dana-reyes"] });
    expect(board.active.map((item) => [item.waitingOn, item.requestedBy])).toEqual([[[], undefined], [[], "dana-reyes"]]);
  });

  it("shows anyone else their own that need revision, and everything else open as active", async () => {
    const h = setup();
    await seed(h, "2026-12-10-first", { author: "erin-ng" });
    await seed(h, "2026-12-11-second", { author: "sam-ortiz" });
    h.as("dana-reyes");
    await requestChanges(await read(h, "2026-12-10-first"), ["Be clearer"], h.env());
    await requestChanges(await read(h, "2026-12-11-second"), ["Be clearer"], h.env());

    h.as("erin-ng");
    const board = await fetchBoard(h.src);
    expect(board.team.productOwner).toBe(false);
    expect(board.waitingForMe.map((item) => item.id)).toEqual(["2026-12-10-first"]);
    expect(board.active.map((item) => item.id)).toEqual(["2026-12-11-second"]);
  });

  it("skips the second and third requests without drafts, and then shows none", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "A draft", body: "Text\n" }, DAY);
    expect(started.ok).toBe(true);
    h.world.requests.length = 0;
    const quick = await fetchBoard(h.src, { drafts: false });
    expect(quick.active).toEqual([]);
    expect(operations(h)).toEqual(["Board"]);

    h.world.requests.length = 0;
    const full = await fetchBoard(h.src);
    expect(full.active.map((item) => item.state)).toEqual(["draft"]);
    expect(operations(h)).toEqual(["Board", "Board", "Texts"]);
  });

  it("lets a draft that was submitted be an open item, not a draft too", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "A draft", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    await submit(started.item, h.env());
    const board = await fetchBoard(h.src);
    expect(board.active.map((item) => item.state)).toEqual(["waiting"]);
  });

  it("stays within its limits with 130 open items, and says what it left out", async () => {
    const h = setup();
    for (let i = 0; i < 130; i += 1) await seed(h, `2026-01-${String(1 + (i % 28)).padStart(2, "0")}-item-${i}`, { author: "erin-ng" });
    h.as("dana-reyes");
    h.world.requests.length = 0;
    const board = await fetchBoard(h.src);
    expect(board.waitingForMe).toHaveLength(100);
    expect(board.more).toBe(30);
    expect(operations(h)).toEqual(["Board", "Board"]);
    const quick = await fetchBoard(h.src, { drafts: false });
    expect(quick.waitingForMe).toHaveLength(100);
    expect(quick.more).toBe(30);
  });

  it("never takes the author's open ones past the limit for drafts", async () => {
    const h = setup();
    for (let i = 0; i < 101; i += 1) await seed(h, `2026-01-${String(1 + (i % 28)).padStart(2, "0")}-item-${i}`, { author: "erin-ng" });
    h.as("erin-ng");
    const board = await fetchBoard(h.src);
    expect(board.active.filter((item) => item.state === "draft")).toEqual([]);
    expect(board).toMatchObject({ more: 1 });
  });

  it("says nothing is left out for exactly 100, whatever other branches have work/ in their name", async () => {
    const h = setup();
    for (let i = 0; i < 100; i += 1) await seed(h, `2026-02-${String(1 + (i % 28)).padStart(2, "0")}-item-${i}`);
    h.as("dana-reyes");
    expect(await fetchBoard(h.src)).toMatchObject({ more: 0 });
    for (const name of ["yard-work/2026-02-01-shed", "work/notes"]) await createBranch(h.src, name, "main");
    expect(await fetchBoard(h.src)).toMatchObject({ more: 0 });
  });

  it("lists no other branch that has work/ in its name", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "A draft", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    for (const name of [`home${branchOf(started.item.id)}`, `old/${branchOf(started.item.id)}`]) await createBranch(h.src, name, branchOf(started.item.id));
    expect((await fetchBoard(h.src)).active.map((item) => item.id)).toEqual([started.item.id]);
  });
});

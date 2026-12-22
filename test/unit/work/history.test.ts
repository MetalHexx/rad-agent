import { describe, expect, it } from "vitest";
import { requestReviews, submitReview } from "../../../src/github/pulls.js";
import { accept, askToLook, requestChanges, submit } from "../../../src/work/decide.js";
import { approvedToAccept, findDeclineComment, foldRevisions, historyOf, lastSaver, looks, resubmissions, revisions, type Did, type HistoryEntry } from "../../../src/work/history.js";
import { branchOf } from "../../../src/work/id.js";
import type { PullData } from "../../../src/work/queries.js";
import { saveWork } from "../../../src/work/save.js";
import { read, seed, setup, type Harness } from "./harness.js";

const ID = "2026-12-17-claim-status";
const [ERIN, DANA, SAM] = ["erin-ng", "dana-reyes", "sam-ortiz"] as const;
const owner = (login: string): boolean => [DANA, SAM].includes(login as typeof DANA);

/** `minutes` after it was submitted. */
const at = (minutes: number): string => new Date(Date.UTC(2026, 11, 17, 10) + minutes * 60_000).toISOString().replace(".000Z", "Z");

/** Erin's pull request, submitted at 0, with whatever happened to it since. */
const pullWith = (o: Partial<PullData>): PullData => ({
  state: "OPEN",
  number: 1,
  isCrossRepository: false,
  headRefName: `work/${ID}`,
  baseRefName: "main",
  title: "Claim status",
  createdAt: at(0),
  updatedAt: at(9999),
  headOid: "",
  author: ERIN,
  comments: 0,
  requested: [],
  reviews: [],
  changedFiles: 1,
  files: [],
  commentList: [],
  commits: [],
  asks: [],
  ...o,
});
const review = (login: string, state: string, minutes: number, body = "") => ({ login, state, at: at(minutes), body });
const ask = (login: string, asked: string, minutes: number) => ({ login, asked, at: at(minutes) });
const commit = (login: string, minutes: number, merge = false) => ({ login, at: at(minutes), merge });
const entry = (what: Did["what"], who: string, minutes: number): Did => ({ who, at: at(minutes), what });

/** The story in short: who did what. */
const told = (history: readonly HistoryEntry[]): string[] => history.map((row) => `${row.who}: ${row.what}${row.what === "asked to look" ? ` ${row.asked.join("+")}` : ""}`);

describe("historyOf", () => {
  it("tells a real one, from GitHub, as the people lived it", () => {
    const pull = pullWith({
      state: "MERGED",
      createdAt: "2026-12-19T01:47:28Z",
      commits: ["2026-12-19T01:45:47Z", "2026-12-19T05:59:34Z"].map((when) => ({ login: ERIN, at: when, merge: false })),
      asks: ["2026-12-19T01:47:29Z", "2026-12-19T06:10:33Z"].map((when) => ({ login: ERIN, asked: DANA, at: when })),
      reviews: [
        { login: DANA, state: "CHANGES_REQUESTED", at: "2026-12-19T05:39:56Z", body: "1. Say who" },
        { login: DANA, state: "APPROVED", at: "2026-12-19T06:29:10Z", body: "" },
      ],
      mergedBy: DANA,
      mergedAt: "2026-12-19T06:29:13Z",
    });
    expect(historyOf(pull, undefined, owner)).toEqual([
      { who: ERIN, at: "2026-12-19T01:47:28Z", what: "submitted" },
      { who: DANA, at: "2026-12-19T05:39:56Z", what: "requested changes", text: "1. Say who" },
      { who: ERIN, at: "2026-12-19T05:59:34Z", what: "revised" },
      { who: ERIN, at: "2026-12-19T06:10:33Z", what: "submitted again" },
      { who: DANA, at: "2026-12-19T06:29:13Z", what: "accepted" },
    ]);
  });

  it("is empty for a draft, and leaves out a review or a comment with no words", () => {
    expect(historyOf(undefined, undefined, owner)).toEqual([]);
    const pull = pullWith({ reviews: [review(DANA, "COMMENTED", 2, " ")], commentList: [{ login: SAM, at: at(3), body: "\u200b" }] });
    expect(historyOf(pull, undefined, owner)).toEqual([entry("submitted", ERIN, 0)]);
  });

  it("keeps a review that was dismissed, with what it said", () => {
    const pull = pullWith({ reviews: [review(DANA, "DISMISSED", 2, "1. Say who pays")], asks: [ask(ERIN, DANA, 60)] });
    expect(historyOf(pull, undefined, owner).slice(1)).toEqual([
      { who: DANA, at: at(2), what: "dismissed", text: "1. Say who pays" },
      { who: ERIN, at: at(60), what: "asked to look", asked: [DANA] },
    ]);
  });

  it("tells the reason with the decline and not as a comment of its own", () => {
    const reason = { login: DANA, at: at(3), body: "Declined: Not this year" };
    const pull = pullWith({ state: "CLOSED", closedBy: { login: DANA, at: at(4) }, commentList: [{ login: SAM, at: at(2), body: "Too big for us" }, reason] });
    expect(historyOf(pull, reason, owner).slice(1)).toEqual([
      { who: SAM, at: at(2), what: "commented", text: "Too big for us" },
      { who: DANA, at: at(4), what: "declined", text: "Not this year" },
    ]);
  });

  it("cuts what someone wrote at 6,000 characters, on a line that says so", () => {
    const pull = pullWith({ reviews: [review(DANA, "CHANGES_REQUESTED", 2, `1. ${"x".repeat(5997)}`), review(SAM, "CHANGES_REQUESTED", 3, `1. ${"x".repeat(5998)}`)] });
    const [, whole, cut] = historyOf(pull, undefined, owner);
    expect(whole!.text).toBe(`1. ${"x".repeat(5997)}`);
    expect(cut!.text).toBe(`1. ${"x".repeat(5993)}\n...`);
  });

  it("starts a new revision when something happened between two saves", () => {
    const pull = pullWith({ commits: [commit(ERIN, 10), commit(ERIN, 11), commit(ERIN, 20)], commentList: [{ login: DANA, at: at(15), body: "Better" }] });
    expect(told(historyOf(pull, undefined, owner))).toEqual(["erin-ng: submitted", "erin-ng: revised", "dana-reyes: commented", "erin-ng: revised"]);
  });

  it("reads as someone for every account GitHub no longer knows", () => {
    const { author: _gone, ...rest } = pullWith({ commits: [{ at: at(10), merge: false }], asks: [{ at: at(20) }], reviews: [{ state: "APPROVED", at: at(30), body: "" }] });
    expect(told(historyOf(rest, undefined, owner))).toEqual(["someone: submitted", "someone: revised", "someone: asked to look someone", "someone: approved"]);
  });
});

describe("revisions", () => {
  it("are the saves after it was submitted, without the ones that only bring another branch in", () => {
    const commits = [commit(ERIN, -5), commit(ERIN, 0), commit(ERIN, 3), commit(DANA, 6, true), commit(DANA, 9)];
    expect(revisions({ createdAt: at(0), commits })).toEqual([entry("revised", ERIN, 3), entry("revised", DANA, 9)]);
  });

  it("in a row by one person count once, at the last one's time", () => {
    const [submitted, commented] = [entry("submitted", ERIN, 0), entry("commented", DANA, 500)];
    const saves = [entry("revised", ERIN, 1), entry("revised", "Erin-Ng", 400), entry("revised", SAM, 401)];
    expect(foldRevisions([submitted, ...saves, commented])).toEqual([submitted, saves[1], saves[2], commented]);
  });
});

describe("lastSaver", () => {
  it("is who made the latest revision, whatever happened since", () => {
    const story = [entry("submitted", ERIN, 0), entry("revised", ERIN, 10), entry("revised", DANA, 20), entry("commented", SAM, 30), entry("requested changes", SAM, 40)];
    expect(lastSaver(story)).toBe(DANA);
  });

  it("is nobody when it was never revised", () => {
    expect(lastSaver([entry("submitted", ERIN, 0), entry("approved", DANA, 5)])).toBeUndefined();
    expect(lastSaver([])).toBeUndefined();
  });

  it("is the later one of two people who saved a minute apart, as their saves are not folded", () => {
    const pull = pullWith({ commits: [commit(ERIN, 10), commit(DANA, 11)] });
    expect(lastSaver(historyOf(pull, undefined, owner))).toBe(DANA);
  });
});

describe("resubmissions", () => {
  const changes = (login: string, minutes: number) => review(login, "CHANGES_REQUESTED", minutes);

  it("are requests to someone who had asked for changes", () => {
    const pull = { reviews: [changes(DANA, 60)], asks: [ask(ERIN, DANA, 1), ask(ERIN, SAM, 90), ask(ERIN, DANA, 120)] };
    expect(resubmissions(pull, owner)).toEqual([entry("submitted again", ERIN, 120)]);
  });

  it("are not requests to someone who doesn't decide, whatever they asked for", () => {
    const pull = { reviews: [changes("priya-nair", 60)], asks: [ask(DANA, "priya-nair", 120)] };
    expect(resubmissions(pull, owner)).toEqual([]);
    expect(told(looks(pull, [], owner))).toEqual(["dana-reyes: asked to look priya-nair"]);
  });

  it("go by the last thing the person decided: a plain comment changes nothing, an approval settles it", () => {
    const asks = [ask(ERIN, DANA, 120)];
    expect(resubmissions({ reviews: [changes(DANA, 60), review(DANA, "COMMENTED", 70, "Soon?")], asks }, owner)).toHaveLength(1);
    expect(resubmissions({ reviews: [changes(DANA, 60), review(DANA, "APPROVED", 70)], asks }, owner)).toEqual([]);
  });

  it("count once for requests close together by one person, and again for a later one or someone else's", () => {
    const reviews = [changes(DANA, 60), changes(SAM, 61)];
    expect(resubmissions({ reviews, asks: [ask(ERIN, DANA, 120), ask(ERIN, SAM, 125)] }, owner)).toEqual([entry("submitted again", ERIN, 120)]);
    expect(resubmissions({ reviews, asks: [ask(ERIN, DANA, 120), ask(ERIN, SAM, 126)] }, owner)).toHaveLength(2);
    expect(resubmissions({ reviews, asks: [ask(ERIN, DANA, 120), ask(DANA, SAM, 121)] }, owner)).toHaveLength(2);
  });

  it("are two when changes were requested in between, however quick the round was", () => {
    const pull = { reviews: [changes(DANA, 1), changes(DANA, 3)], asks: [ask(ERIN, DANA, 2), ask(ERIN, DANA, 5)] };
    expect(resubmissions(pull, owner)).toEqual([entry("submitted again", ERIN, 2), entry("submitted again", ERIN, 5)]);
  });
});

describe("looks", () => {
  const submitted = entry("submitted", ERIN, 0);
  const again = entry("submitted again", ERIN, 100);
  const asks = (...list: Array<ReturnType<typeof ask>>) => ({ asks: list, reviews: [] });
  const look = (who: string, minutes: number, ...asked: string[]) => ({ who, at: at(minutes), what: "asked to look", asked });

  it("leave out a product owner asked as a part of submitting, the first time or again", () => {
    expect(looks(asks(ask(ERIN, DANA, 0), ask(ERIN, SAM, 5), ask(ERIN, SAM, 98), ask(ERIN, DANA, 100)), [submitted, again], owner)).toEqual([]);
  });

  it("tell a product owner asked later or by someone else, and anyone who is not one", () => {
    expect(looks(asks(ask(ERIN, DANA, 6)), [submitted], owner)).toEqual([look(ERIN, 6, DANA)]);
    expect(looks(asks(ask(DANA, SAM, 1)), [submitted], owner)).toEqual([look(DANA, 1, SAM)]);
    expect(looks(asks(ask(ERIN, "priya-nair", 1)), [submitted], owner)).toEqual([look(ERIN, 1, "priya-nair")]);
  });

  it("are one entry with every name when one person asked them close together", () => {
    const list = asks(ask(DANA, "priya-nair", 20), ask(ERIN, "lee-wu", 21), ask(DANA, SAM, 22), ask(DANA, "Priya-Nair", 23), ask(DANA, "lee-wu", 26));
    expect(looks(list, [submitted], owner)).toEqual([look(DANA, 20, "priya-nair", SAM), look(ERIN, 21, "lee-wu"), look(DANA, 26, "lee-wu")]);
  });

  it("are not the requests that submit it again", () => {
    expect(looks({ asks: [ask(ERIN, DANA, 100)], reviews: [review(DANA, "CHANGES_REQUESTED", 50)] }, [submitted], owner)).toEqual([]);
  });
});

describe("approvedToAccept", () => {
  const accepted = entry("accepted", DANA, 60);
  const approved = entry("approved", DANA, 59);

  it("is an approval without a word by the person who accepted it right after", () => {
    expect(approvedToAccept(approved, accepted)).toBe(true);
  });

  it.each<[string, HistoryEntry, Did | undefined]>([
    ["one that says something", { ...approved, text: "Well put" }, accepted],
    ["someone else's", { ...approved, who: SAM }, accepted],
    ["one long before", { ...approved, at: at(50) }, accepted],
    ["one after it", { ...approved, at: at(61) }, accepted],
    ["one while it is still open", approved, undefined],
    ["one before a decline", approved, entry("declined", DANA, 60)],
    ["a request for changes", { ...approved, what: "requested changes" }, accepted],
  ])("is not %s", (_name, candidate, ending) => expect(approvedToAccept(candidate, ending)).toBe(false));
});

describe("the history GitHub gives", () => {
  const history = async (h: Harness) => told((await read(h, ID)).history);

  async function submitAgain(h: Harness, body: string): Promise<void> {
    h.as(ERIN);
    const { blob } = await read(h, ID);
    const saved = await saveWork(h.src, { id: ID, blob }, { title: "Claim status", body });
    if (!saved.ok) throw new Error(saved.text);
    expect((await submit(saved.item, h.env())).ok).toBe(true);
  }

  it("tells two rounds and the end, with both product owners asked each time", async () => {
    const h = setup({ approvals: 1 });
    await seed(h, ID, { title: "Claim status", submitted: false });
    h.as(ERIN);
    await submit(await read(h, ID), h.env());
    for (const round of ["One", "Two"]) {
      h.as(DANA);
      await requestChanges(await read(h, ID), [round], h.env());
      await submitAgain(h, `${round} done\n`);
    }
    h.as(DANA);
    expect((await accept(await read(h, ID), h.env())).ok).toBe(true);
    const round = ["dana-reyes: requested changes", "erin-ng: revised", "erin-ng: submitted again"];
    expect(await history(h)).toEqual(["erin-ng: submitted", ...round, ...round, "dana-reyes: accepted"]);
  });

  it("tells who was asked to take a look, with the note, and keeps an approval that wasn't enough", async () => {
    const h = setup({ approvals: 2 });
    h.repo.access["priya-nair"] = "write";
    await seed(h, ID, { title: "Claim status" });
    h.as(DANA);
    await askToLook(await read(h, ID), "priya-nair", "Is this yours?", h.env());
    await accept(await read(h, ID), h.env());
    expect(await history(h)).toEqual(["erin-ng: submitted", "dana-reyes: asked to look priya-nair+sam-ortiz", "dana-reyes: commented", "dana-reyes: approved"]);
  });

  it("does not tell that the main branch was brought in, or that someone still asked was asked again", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.repo.write("README.md", "Welcome\n");
    h.repo.updateBranch(branchOf(ID));
    h.as(DANA);
    for (let i = 0; i < 6; i += 1) await requestReviews(h.src, 1, [SAM]);
    expect(await history(h)).toEqual(["erin-ng: submitted", "dana-reyes: asked to look sam-ortiz"]);
  });

  it("keeps what a reviewer wrote", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.as(DANA);
    await requestChanges(await read(h, ID), ["One"], h.env());
    const { head } = await read(h, ID);
    h.as(SAM);
    await submitReview(h.src, 1, { event: "APPROVE", body: "Fine by me", commit: head! });
    expect((await read(h, ID)).history.map((row) => row.text)).toEqual([undefined, "1. One", "Fine by me"]);
  });
});

describe("findDeclineComment", () => {
  const said = (login: string, at: string, body: string) => ({ login, at, body });
  const closed = (commentList: PullData["commentList"]): PullData => pullWith({ state: "CLOSED", closedBy: { login: "Dana-Reyes", at: "5" }, commentList });

  it("is the last reason the person who closed it left before closing it", () => {
    const last = said("dana-reyes", "4", "Declined: Not this year");
    const comments = [said("dana-reyes", "2", "Declined: Too big"), last, said("sam-ortiz", "4", "Declined: No"), said("dana-reyes", "5", "Thanks"), said("dana-reyes", "6", "Declined: Later")];
    expect(findDeclineComment(closed(comments))).toBe(last);
  });

  it("is nothing for one still open, or when nobody left a reason", () => {
    expect(findDeclineComment(pullWith({ commentList: [said("dana-reyes", "2", "Declined: No")] }))).toBeUndefined();
    expect(findDeclineComment(closed([said("dana-reyes", "2", "Closing this")]))).toBeUndefined();
  });
});

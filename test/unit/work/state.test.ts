import { describe, expect, it } from "vitest";
import type { TeamNow } from "../../../src/team/shared.js";
import { itemOf, latestOf, latestRequests, newestFirst, peopleOf, pickPull, stateOf, type ItemOnGitHub, type WorkState } from "../../../src/work/state.js";

const owner = (login: string): boolean => ["dana", "sam"].includes(login);
const review = (login: string, state: string, at: string) => ({ login, state, at });
const ask = (asked: string, at: string) => ({ asked, at });
const open = (o: Partial<NonNullable<ItemOnGitHub["pull"]>> = {}): ItemOnGitHub => ({ onMain: false, pull: { state: "OPEN", requested: [], asks: [], reviews: [], ...o } });
const ended = (state: "MERGED" | "CLOSED", onMain: boolean): ItemOnGitHub => ({ ...open({ state }), onMain });

describe("stateOf", () => {
  const table: Array<[string, ItemOnGitHub, WorkState]> = [
    ["only a branch", { onMain: false }, "draft"],
    ["an open pull request nobody has looked at", open({ requested: ["dana", "sam"] }), "waiting"],
    ["a request for changes from a product owner", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "needs-revision"],
    ["a request for changes, then asked again", open({ requested: ["dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a request for changes, then a plain comment", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "COMMENTED", "3")] }), "needs-revision"],
    ["a request for changes, then asked again, and a plain comment on that", open({ asks: [ask("dana", "1"), ask("Dana", "3")], reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "COMMENTED", "4")] }), "waiting"],
    ["a request for changes after being asked", open({ asks: [ask("dana", "1")], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "needs-revision"],
    ["a second request for changes after being asked again", open({ asks: [ask("dana", "3")], reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "CHANGES_REQUESTED", "4")] }), "needs-revision"],
    ["a request for changes, then someone else or nobody known was asked", open({ asks: [ask("sam", "3"), { at: "3" }], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "needs-revision"],
    ["a request for changes, then an approval", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "APPROVED", "3")] }), "waiting"],
    ["an approval, then a request for changes", open({ reviews: [review("dana", "APPROVED", "2"), review("dana", "CHANGES_REQUESTED", "3")] }), "needs-revision"],
    ["a dismissed request for changes", open({ reviews: [review("dana", "DISMISSED", "2")] }), "waiting"],
    ["a request for changes from someone who is not a product owner", open({ reviews: [review("erin", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a request for changes from a former product owner", open({ reviews: [review("former", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a request for changes from a deleted account", open({ reviews: [{ state: "CHANGES_REQUESTED", at: "2" }] }), "waiting"],
    ["one owner asked again, another still standing", open({ requested: ["dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("sam", "CHANGES_REQUESTED", "3")] }), "needs-revision"],
    ["reviews written in a different case", open({ requested: ["Dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a merged pull request", ended("MERGED", true), "accepted"],
    ["a merged pull request that is no longer on main", ended("MERGED", false), "accepted"],
    ["on main with no pull request", { onMain: true }, "accepted"],
    ["on main, its pull request closed", ended("CLOSED", true), "accepted"],
    ["a closed pull request", ended("CLOSED", false), "declined"],
  ];
  for (const [name, item, expected] of table) it(`${name} is ${expected}`, () => expect(stateOf(item, owner)).toBe(expected));
});

describe("latestRequests", () => {
  it("are what each product owner decided last, whoever was asked since", () => {
    const [first, last] = [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "CHANGES_REQUESTED", "4")];
    const others = [review("sam", "CHANGES_REQUESTED", "3"), review("sam", "APPROVED", "5"), review("erin", "CHANGES_REQUESTED", "6")];
    expect(latestRequests([first, ...others, last, review("dana", "COMMENTED", "7")], owner)).toEqual([last]);
  });
});

describe("newestFirst", () => {
  it("puts the newest review first, and of two made at the same time the one later in the list, which is the one latestOf takes", () => {
    const [old, tied, tiedLater, newest] = [review("dana", "CHANGES_REQUESTED", "2"), review("sam", "CHANGES_REQUESTED", "3"), review("erin", "CHANGES_REQUESTED", "3"), review("pat", "CHANGES_REQUESTED", "4")];
    expect(newestFirst([tied, old, newest, tiedLater])).toEqual([newest, tiedLater, tied, old]);
    expect(newestFirst([old, tied, tiedLater])[0]).toBe(latestOf([old, tied, tiedLater]));
    expect(newestFirst([])).toEqual([]);
  });
});

describe("peopleOf", () => {
  const person = (github: string, ...roles: string[]) => ({ name: github, github, roles });
  const team = { file: { kind: "ok", team: { version: 1, name: "Claims", members: [person("dana", "product-owner"), person("sam", "product-owner"), person("erin")] }, text: "", sha: "" } } as unknown as TeamNow;
  const pull = (o: { author?: string; requested?: string[]; reviews?: Array<ReturnType<typeof review>> }) => ({ requested: [], asks: [], reviews: [], ...o });

  it("a waiting one waits for the product owners asked, and nobody else who was", () => {
    expect(peopleOf("waiting", pull({ author: "erin", requested: ["priya", "Sam"] }), team)).toEqual({ waitingOn: ["Sam"] });
  });

  it("a waiting one nobody was asked about waits for every product owner but its author", () => {
    expect(peopleOf("waiting", pull({ author: "erin" }), team)).toEqual({ waitingOn: ["dana", "sam"] });
    expect(peopleOf("waiting", pull({ author: "Dana", requested: ["priya"] }), team)).toEqual({ waitingOn: ["sam"] });
    expect(peopleOf("waiting", pull({}), team)).toEqual({ waitingOn: ["dana", "sam"] });
    expect(peopleOf("waiting", pull({ author: "erin" }), { ...team, file: { kind: "none" } })).toEqual({ waitingOn: [] });
  });

  it("one that needs revision has whoever made the latest request that still stands", () => {
    const reviews = [review("dana", "CHANGES_REQUESTED", "2"), review("sam", "CHANGES_REQUESTED", "3")];
    expect(peopleOf("needs-revision", pull({ author: "erin", reviews }), team)).toEqual({ waitingOn: [], requestedBy: "sam" });
    expect(peopleOf("needs-revision", pull({ author: "erin", reviews, requested: ["sam"] }), team)).toEqual({ waitingOn: [], requestedBy: "dana" });
  });

  it("a draft and a decided one are with nobody", () => {
    expect(peopleOf("draft", undefined, team)).toEqual({ waitingOn: [] });
    expect(peopleOf("accepted", pull({ author: "erin", requested: ["dana"] }), team)).toEqual({ waitingOn: [] });
  });
});

describe("which pull request counts", () => {
  const pull = (number: number, state: "OPEN" | "CLOSED" | "MERGED") => ({ number, state });

  it("takes an open one, else the newest", () => {
    expect(pickPull([pull(1, "CLOSED"), pull(2, "OPEN"), pull(3, "CLOSED")])).toEqual(pull(2, "OPEN"));
    expect(pickPull([pull(3, "CLOSED"), pull(1, "MERGED")])).toEqual(pull(3, "CLOSED"));
    expect(pickPull([pull(1, "CLOSED"), pull(2, "MERGED")])).toEqual(pull(2, "MERGED"));
    expect(pickPull([])).toBeUndefined();
  });

  it("a closed pull request followed by a new one is read from the new one", () => {
    expect(stateOf(ended("CLOSED", false), owner)).toBe("declined");
    const picked = pickPull([pull(1, "CLOSED"), pull(2, "OPEN")]);
    expect(picked?.number).toBe(2);
    expect(stateOf(open({ requested: ["dana"] }), owner)).toBe("waiting");
  });

  it("ignores a fork, another kind of branch and another base", () => {
    const base = { state: "OPEN" as const, number: 1, isCrossRepository: false, headRefName: "work/2026-12-17-claim-status", baseRefName: "main" };
    expect(itemOf(base, "main")).toBe("2026-12-17-claim-status");
    expect(itemOf({ ...base, isCrossRepository: true }, "main")).toBeUndefined();
    expect(itemOf({ ...base, headRefName: "feature/claim-status" }, "main")).toBeUndefined();
    expect(itemOf({ ...base, headRefName: "work/claim-status" }, "main")).toBeUndefined();
    expect(itemOf({ ...base, baseRefName: "develop" }, "main")).toBeUndefined();
  });
});

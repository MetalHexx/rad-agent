import { describe, expect, it } from "vitest";
import { itemOf, pickPull, stateOf, type ItemOnGitHub, type WorkState } from "../../../src/work/state.js";

const owner = (login: string): boolean => ["dana", "sam"].includes(login);
const review = (login: string, state: string, at: string) => ({ login, state, at });
const open = (o: { requested?: string[]; reviews?: Array<{ login: string; state: string; at: string }> } = {}): ItemOnGitHub => ({
  onMain: false,
  pull: { state: "OPEN", requested: o.requested ?? [], reviews: o.reviews ?? [] },
});

describe("stateOf", () => {
  const table: Array<[string, ItemOnGitHub, WorkState]> = [
    ["only a branch", { onMain: false }, "draft"],
    ["an open pull request nobody has looked at", open({ requested: ["dana", "sam"] }), "waiting"],
    ["a request for changes from a product owner", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "needs-revision"],
    ["a request for changes, then asked again", open({ requested: ["dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a request for changes, then a plain comment", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "COMMENTED", "3")] }), "needs-revision"],
    ["a request for changes, then an approval", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "APPROVED", "3")] }), "waiting"],
    ["an approval, then a request for changes", open({ reviews: [review("dana", "APPROVED", "2"), review("dana", "CHANGES_REQUESTED", "3")] }), "needs-revision"],
    ["a dismissed request for changes", open({ reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("dana", "DISMISSED", "3")] }), "waiting"],
    ["a request for changes from someone who is not a product owner", open({ reviews: [review("erin", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a request for changes from a former product owner", open({ reviews: [review("former", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["one owner asked again, another still standing", open({ requested: ["dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2"), review("sam", "CHANGES_REQUESTED", "3")] }), "needs-revision"],
    ["reviews written in a different case", open({ requested: ["Dana"], reviews: [review("dana", "CHANGES_REQUESTED", "2")] }), "waiting"],
    ["a merged pull request", { onMain: true, pull: { state: "MERGED", requested: [], reviews: [] } }, "accepted"],
    ["a merged pull request that is no longer on main", { onMain: false, pull: { state: "MERGED", requested: [], reviews: [] } }, "accepted"],
    ["on main with no pull request", { onMain: true }, "accepted"],
    ["on main, its pull request closed", { onMain: true, pull: { state: "CLOSED", requested: [], reviews: [] } }, "accepted"],
    ["a closed pull request", { onMain: false, pull: { state: "CLOSED", requested: [], reviews: [] } }, "declined"],
  ];
  for (const [name, item, expected] of table) it(`${name} is ${expected}`, () => expect(stateOf(item, owner)).toBe(expected));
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
    const closed = { onMain: false, pull: { state: "CLOSED" as const, requested: [], reviews: [] } };
    expect(stateOf(closed, owner)).toBe("declined");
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

import { describe, expect, it } from "vitest";
import { commentOnPull } from "../../../src/github/pulls.js";
import { requestChanges } from "../../../src/work/decide.js";
import { findDeclineComment, historyOf } from "../../../src/work/history.js";
import type { PullData } from "../../../src/work/queries.js";
import { read, seed, setup } from "./harness.js";

const ID = "2026-12-17-claim-status";

/** Erin's pull request, asked at 1, with whatever happened to it since. */
const pullWith = (o: Partial<PullData>): PullData => ({
  state: "OPEN",
  number: 1,
  isCrossRepository: false,
  headRefName: `work/${ID}`,
  baseRefName: "main",
  title: "Claim status",
  createdAt: "1",
  updatedAt: "9",
  headOid: "",
  author: "erin-ng",
  comments: 0,
  requested: [],
  reviews: [],
  changedFiles: 1,
  files: [],
  commentList: [],
  ...o,
});

describe("historyOf", () => {
  it("tells the story in order", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status" });
    h.as("dana-reyes");
    await requestChanges(await read(h, ID), ["One"], h.env());
    h.as("erin-ng");
    await commentOnPull(h.src, 1, "Thanks, working on it");
    const item = await read(h, ID);
    expect(item.history.map((row) => [row.who, row.what])).toEqual([["erin-ng", "asked"], ["dana-reyes", "requested changes"], ["erin-ng", "commented"]]);
    expect(item.history[1]!.text).toBe("1. One");
  });

  it("is empty for a draft, and leaves out a review or a comment with no words", () => {
    expect(historyOf(undefined, undefined)).toEqual([]);
    const pull = pullWith({ reviews: [{ login: "dana-reyes", state: "COMMENTED", at: "2", body: " " }], commentList: [{ login: "sam-ortiz", at: "3", body: "\u200b" }] });
    expect(historyOf(pull, undefined)).toEqual([{ who: "erin-ng", at: "1", what: "asked" }]);
  });

  it("tells the reason with the decline and not as a comment of its own", () => {
    const reason = { login: "dana-reyes", at: "3", body: "Declined: Not this year" };
    const pull = pullWith({ state: "CLOSED", closedBy: { login: "dana-reyes", at: "4" }, commentList: [{ login: "sam-ortiz", at: "2", body: "Too big for us" }, reason] });
    expect(historyOf(pull, reason).slice(1)).toEqual([
      { who: "sam-ortiz", at: "2", what: "commented", text: "Too big for us" },
      { who: "dana-reyes", at: "4", what: "declined", text: "Not this year" },
    ]);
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

import { describe, expect, it } from "vitest";
import { changeSummary } from "../../../src/team/change-words.js";
import { guardWords, normalizeRoles, pullBody, sentForReview } from "../../../src/team/words.js";

describe("guardWords", () => {
  it("tells the agent to stop and to send the person to where they can do it", () => {
    const blocked =
      "Blocked on purpose. Accepting, declining and merging the team's work is for a person. Do not retry this or look for another way. Tell the person what you were trying to do, and that they can do it";
    expect(guardWords(true)).toBe(`${blocked} in /work or on GitHub.`);
    expect(guardWords(false)).toBe(`${blocked} on GitHub.`);
  });
});

describe("sentForReview", () => {
  const URL = "https://github.com/Acme/team/pull/1";
  it.each([
    [[], ""],
    [["dana-reyes"], ": @dana-reyes"],
    [["dana-reyes", "sam-ortiz"], ": @dana-reyes or @sam-ortiz"],
    [["dana-reyes", "sam-ortiz", "erin-ng"], ": @dana-reyes, @sam-ortiz or @erin-ng"],
  ])("says when it takes effect, and that any one of %j can see to it", (owners, who) => {
    expect(sentForReview(URL, owners)).toBe(`Sent for review: ${URL}. It takes effect once a product owner approves it${who}.`);
  });
});

describe("pullBody", () => {
  it("has room for a long name and a long GitHub name, and still cuts a text without end", () => {
    const what = changeSummary({ name: "N".repeat(100), github: "g".repeat(39), before: [], after: ["product-owner"] });
    expect(what).toContain(`${"N".repeat(100)} (@${"g".repeat(39)}) goes from team member to product owner.`);
    expect(pullBody(what).startsWith(`${what}\n\n`)).toBe(true);
    expect(pullBody("x".repeat(1000)).split("\n")[0]).toHaveLength(300);
  });
});

describe("normalizeRoles", () => {
  it("takes what a person types, and what someone without a role is called for no role", () => {
    expect(normalizeRoles("Product owner, tech lead, tech-lead")).toEqual(["product-owner", "tech-lead"]);
    expect(normalizeRoles("team member")).toEqual([]);
    expect(normalizeRoles("Team Member, product owner")).toEqual(["product-owner"]);
    expect(normalizeRoles("what?")).toBeUndefined();
  });
});

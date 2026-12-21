import { describe, expect, it } from "vitest";
import { isRepoName, repoFromAddress, sameLogin } from "../../../src/github/address.js";

describe("repoFromAddress", () => {
  it.each([
    "https://github.com/Acme/widgets",
    "http://www.github.com/Acme/widgets/",
    "github.com/Acme/widgets.git",
    "git@github.com:Acme/widgets.git",
    "Acme/widgets",
  ])("reduces %s to owner/name with the case as typed", (text) => {
    expect(repoFromAddress(text)).toBe("Acme/widgets");
  });

  it.each(["https://github.com/Acme/widgets/issues", "https://example.com/Acme/widgets", "https://github.com/Acme/..", "widgets", ""])(
    "returns %j unchanged",
    (text) => {
      expect(repoFromAddress(text)).toBe(text);
    },
  );
});

describe("isRepoName", () => {
  it("accepts owner/name and nothing else", () => {
    expect(isRepoName("Acme/widgets.v2_x")).toBe(true);
    for (const text of ["widgets", "a/b/c", "a/..", "a/.", "a b/c", "https://github.com/a/b", ""]) expect(isRepoName(text)).toBe(false);
  });
});

describe("sameLogin", () => {
  it("takes two spellings of one account for the same, and nothing else", () => {
    expect(sameLogin("Dana-Reyes", "dana-reyes")).toBe(true);
    expect(sameLogin("dana-reyes", "dana")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { isLogin, isRepoName, repoFromAddress, sameLogin } from "../../../src/github/address.js";

describe("isLogin", () => {
  it("accepts a login with letters, digits, hyphens and underscores (a managed company account has one)", () => {
    for (const text of ["dana-reyes", "Dana", "jane_acme", "a", "x".repeat(39)]) expect(isLogin(text)).toBe(true);
  });

  it("refuses anything else", () => {
    for (const text of ["", "jane acme", "jane/acme", "@jane", "jane.acme", "x".repeat(40), "jane\n"]) expect(isLogin(text)).toBe(false);
  });
});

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

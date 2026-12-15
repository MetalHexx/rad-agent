import { describe, expect, it } from "vitest";
import { ownersOf, ownershipOf, ownershipWords, parseCodeowners, type Who } from "../../../src/registry/codeowners.js";
import { HOSTILE } from "../../support/registry-fixtures.js";

describe("parseCodeowners", () => {
  it("skips blanks and comments, trims trailing comments and keeps owners", () => {
    const rules = parseCodeowners("# top\n\n*.js @a @org/team  # why\r\n  docs/ b@example.com\n/lonely\n");
    expect(rules).toEqual([
      { pattern: "*.js", owners: ["@a", "@org/team"] },
      { pattern: "docs/", owners: ["b@example.com"] },
      { pattern: "/lonely", owners: [] },
    ]);
  });

  it("reads a leading escaped hash as a literal and drops negations and ranges", () => {
    const rules = parseCodeowners("\\#notes @a\n!skip @b\nfile[0-9].txt @c\nok @d");
    expect(rules).toEqual([
      { pattern: "#notes", owners: ["@a"] },
      { pattern: "ok", owners: ["@d"] },
    ]);
  });
});

describe("ownersOf", () => {
  const owners = (pattern: string, path: string): string[] | undefined => ownersOf([{ pattern, owners: ["@o"] }], path);

  it.each([
    ["*", "README.md", true],
    ["*", "a/b/c.txt", true],
    ["*.js", "app.js", true],
    ["*.js", "src/deep/app.js", true],
    ["*.js", "app.json", false],
    ["/build/logs/", "build/logs/x.log", true],
    ["/build/logs/", "build/logs/a/b.log", true],
    ["/build/logs/", "docs/build/logs/x.log", false],
    ["/build/logs/", "build/logs", false],
    ["docs/*", "docs/getting-started.md", true],
    ["docs/*", "app/docs/getting-started.md", false],
    ["docs/*", "docs/build/troubleshooting.md", false],
    ["apps/", "apps/x.ts", true],
    ["apps/", "src/apps/x.ts", true],
    ["apps/", "apps", false],
    ["/docs/", "docs/a/b.md", true],
    ["/docs/", "src/docs/a.md", false],
    ["/docs", "docs/a/b.md", true],
    ["/docs", "docs.md", false],
    ["**/logs", "build/logs/a.log", true],
    ["**/logs", "logs/a.log", true],
    ["**/logs", "a/b/logs/c/d.log", true],
    ["**/logs", "a/blogs/c.log", false],
    ["docs/**", "docs/a/b.md", true],
    ["a/**/b.md", "a/b.md", true],
    ["a/**/b.md", "a/x/y/b.md", true],
    ["a/**/b.md", "x/a/b.md", false],
    ["*.md?", "a.md1", true],
    ["?.md", "a.md", true],
    ["?.md", "ab.md", false],
    ["README.md", "README.md", true],
    ["README.md", "Readme.md", false],
    ["src/a.js", "src/a.js", true],
    ["src/a.js", "x/src/a.js", false],
    ["src/*.js", "src/sub/a.js", false],
  ])("pattern %s against %s: %s", (pattern, path, expected) => {
    expect(owners(pattern, path)).toEqual(expected ? ["@o"] : undefined);
  });

  it("lets the last matching rule win", () => {
    const rules = parseCodeowners("* @global\n*.js @js\n/docs/ @docs");
    expect(ownersOf(rules, "README.md")).toEqual(["@global"]);
    expect(ownersOf(rules, "src/a.js")).toEqual(["@js"]);
    expect(ownersOf(rules, "docs/a.js")).toEqual(["@docs"]);
  });

  it("answers [] for a rule with no owners, which unowns what an earlier rule claimed", () => {
    const rules = parseCodeowners("* @global\n/docs/");
    expect(ownersOf(rules, "docs/a.md")).toEqual([]);
    expect(ownersOf(rules, "a.md")).toEqual(["@global"]);
  });

  it("answers undefined when nothing matches", () => {
    expect(ownersOf(parseCodeowners("*.js @a"), "a.md")).toBeUndefined();
    expect(ownersOf([], "a.md")).toBeUndefined();
  });

  it("does not hang on a pattern with many wildcards", () => {
    const pattern = "**/".repeat(30) + "x";
    expect(owners(pattern, "a/".repeat(60) + "y")).toBeUndefined();
  });
});

function who(login: string, teams: Record<string, "member" | "unconfirmed"> = {}): { who: Who; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    who: {
      login,
      async teamMember(team) {
        asked.push(team);
        return teams[team] ?? "unconfirmed";
      },
    },
  };
}

describe("ownershipOf", () => {
  it("is owned for the person's own login, ignoring case, and for a team they are in", async () => {
    const { who: w } = who("Ann", { "acme/core": "member" });
    const o = await ownershipOf("/a.md @ann\n/b.md @acme/core\n", ["a.md", "b.md"], w);
    expect(o.files.map((f) => f.result)).toEqual(["owned", "owned"]);
    expect(o.ownsAll).toBe(true);
    expect(o.reviewers).toEqual([]);
    expect(o.unconfirmed).toEqual([]);
  });

  it("is not-owned when every owner is another user, and names them as reviewers", async () => {
    const o = await ownershipOf("*.md @bob @cy\n", ["a.md", "b.md"], who("ann").who);
    expect(o.files.map((f) => f.result)).toEqual(["not-owned", "not-owned"]);
    expect(o.ownsAll).toBe(false);
    expect(o.reviewers).toEqual(["@bob", "@cy"]);
    expect(o.unconfirmed).toEqual([]);
  });

  it("is unconfirmed for an unconfirmed team or an email, and lists them", async () => {
    const o = await ownershipOf("/a.md @bob @acme/core\n/b.md dev@example.com\n", ["a.md", "b.md"], who("ann").who);
    expect(o.files.map((f) => f.result)).toEqual(["unconfirmed", "unconfirmed"]);
    expect(o.ownsAll).toBe(false);
    expect(o.unconfirmed).toEqual(["@acme/core", "dev@example.com"]);
    expect(o.reviewers).toEqual(["@bob", "@acme/core", "dev@example.com"]);
  });

  it("is owned when the person is among several owners, whatever the others are", async () => {
    const o = await ownershipOf("* dev@example.com @acme/other @ann\n", ["a.md"], who("ann").who);
    expect(o.files[0]!.result).toBe("owned");
  });

  it("is no-owner without a rule, with an empty rule or without a CODEOWNERS file, and that does not block ownsAll", async () => {
    const mixed = await ownershipOf("/a.md @ann\n/c.md\n", ["a.md", "b.md", "c.md"], who("ann").who);
    expect(mixed.files.map((f) => f.result)).toEqual(["owned", "no-owner", "no-owner"]);
    expect(mixed.ownsAll).toBe(true);
    const none = await ownershipOf(undefined, ["a.md"], who("ann").who);
    expect(none.files[0]!.result).toBe("no-owner");
    expect(none.ownsAll).toBe(true);
  });

  it("blocks ownsAll when any one file is not owned", async () => {
    const o = await ownershipOf("/a.md @ann\n/b.md @bob\n", ["a.md", "b.md"], who("ann").who);
    expect(o.ownsAll).toBe(false);
  });

  it("asks about each team once", async () => {
    const { who: w, asked } = who("ann", { "acme/core": "member" });
    await ownershipOf("* @acme/Core\n", ["a", "b", "c"], w);
    expect(asked).toHaveLength(1);
  });
});

describe("ownershipWords", () => {
  const inert = (text: string): void => {
    expect(text).not.toMatch(/[\p{Cc}\p{Cf}<>"]/u);
  };

  it("says the person owns everything", async () => {
    const o = await ownershipOf("* @ann", ["a"], who("ann").who);
    expect(ownershipWords(o)).toMatch(/own every file/);
  });

  it("names who reviews the files the person does not own, and the count", async () => {
    const o = await ownershipOf("*.md @bob\n", ["a.md", "b.md"], who("ann").who);
    const words = ownershipWords(o);
    expect(words).toContain("@bob");
    expect(words).toContain("2");
  });

  it("names the owners that could not be confirmed", async () => {
    const o = await ownershipOf("* @acme/core\n", ["a"], who("ann").who);
    expect(ownershipWords(o)).toContain("@acme/core");
  });

  it("keeps hostile owners to single inert lines and names at most five", async () => {
    const hostile = (i: number): string => `@${HOSTILE.replace(/\s/g, "")}${i}`;
    const owners = Array.from({ length: 9 }, (_v, i) => hostile(i));
    const o = await ownershipOf(`* ${owners.join(" ")}\n`, ["a", "b"], who("ann").who);
    const words = ownershipWords(o);
    inert(words);
    expect(words).not.toContain("\n");
    expect(words).toContain("4 more");

    const emails = await ownershipOf(`* ${HOSTILE.replace(/\s+/g, "_")}@x.test\n`, ["a"], who("ann").who);
    inert(ownershipWords(emails));
  });
});

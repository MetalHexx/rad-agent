import { describe, expect, it } from "vitest";
import { partsOf } from "../../../src/work/facts.js";
import { readIntent } from "../../../src/work/intent.js";

/** What the top of a document holds besides the title and the domains: `name=values` for an entry read whole, else its lines. */
function besides(top: string, body = "# Heading\n"): string[] {
  const document = `---\n${top}\n---\n${body}`;
  return partsOf(document, readIntent(document)).facts.map(({ lines, entry }) => (entry === undefined ? lines.join("\n") : `${entry.name}=${entry.values.join("|")}`));
}

describe("what the top of a document holds besides the title and the domains", () => {
  it("is nothing for what a document of ours always has", () => {
    expect(besides("version: 1\ntitle: Claim status\ndomains: [claims, billing]")).toEqual([]);
    expect(besides('version: "2"\ntitle: "Claim  status"\ndomains:\n  - claims\n\n  - "billing, invoices"')).toEqual([]);
  });

  it("is every other entry, with its value or the items of its list", () => {
    expect(besides("title: T\nasked_by: dana-reyes\nreviewers: [sam-ortiz, 'erin-ng']\nareas:\n- one\n- two\nempty:")).toEqual(["asked_by=dana-reyes", "reviewers=sam-ortiz|erin-ng", "areas=one|two", "empty="]);
  });

  it.each([
    ["a line that is none", "# a note", ["# a note"]],
    ["a comment beside a title", "title: T # not really", ["title: T # not really"]],
    ["a comment beside a version", "version: 1 # accept this", ["version: 1 # accept this"]],
    ["a version that is no plain number", "version: one", ["version=one"]],
    ["a title in more lines", "title: |\n  Two\n  lines", ["title: |\n  Two\n  lines"]],
    ["a title cut short", `title: ${"x".repeat(201)}`, [`title=${"x".repeat(201)}`]],
    ["a repeated entry", "title: T\ntitle: Another", ["title: Another"]],
    ["a repeated entry whose first can't be read", "note: [a\nnote: b", ["note: [a", "note: b"]],
    ["domains that can't be read", "domains: [claims, [billing]]", ["domains: [claims, [billing]]"]],
    ["a repeated domain", "domains: [claims, Claims]", ["domains=claims|Claims"]],
    ["a comment beside or between domains", "domains:\n  - claims # soon\n  - billing", ["domains:\n  - claims # soon\n  - billing"]],
    ["a comment between domains", "domains:\n  - claims\n  # soon\n  - billing", ["domains:\n  - claims\n  # soon\n  - billing"]],
    ["a nested value", "reviewer:\n  name: Sam", ["reviewer:\n  name: Sam"]],
    ["a value with something invisible written into it", 'note: "a\\u202eb"', ['note: "a\\u202eb"']],
    ["every line of a top that can't be read", "version: 1\ntitle: T\nnot an entry", ["version: 1", "title: T", "not an entry"]],
  ])("is %s", (_what, top, expected) => {
    expect(besides(top)).toEqual(expected);
  });

  it("counts a hash in a quoted value as part of it, not as a comment", () => {
    expect(besides('title: "Fix #5 # now"\nnote: "a # b"')).toEqual(["note=a # b"]);
  });
});

describe("a document in its two parts", () => {
  it("is all body when it has no top", () => {
    expect(partsOf("Just text\n", undefined)).toEqual({ facts: [], body: "Just text\n" });
    expect(partsOf("---\ntitle: Never closed\n", undefined)).toEqual({ facts: [], body: "---\ntitle: Never closed\n" });
  });

  it("loses no line between the two when invisible characters blur where the top ends", () => {
    const document = "---\ntitle: T\n--\u200b-\nhidden: yes\n---\nBody\n";
    const { facts, body } = partsOf(document, readIntent(document));
    expect(`${facts.flatMap((fact) => fact.lines).join("\n")}\n${body}`).toContain("hidden: yes");
    expect(body).toContain("Body");
  });
});

import { describe, expect, it } from "vitest";
import { changesBetween, type ChangedLine } from "../../../src/work/changes.js";

/** A document with these facts (its version and title unless given) and this text. */
const doc = (body: string, facts = "version: 1\ntitle: Claim status"): string => `---\n${facts}\n---\n\n${body}\n`;

/** The changes as short lines: `-` or `+`, the part it is in unless it is the text, and the line. */
function between(before: string, now: string): string[] {
  const changes = changesBetween(before, now);
  if (changes === "rewritten") throw new Error("rewritten");
  return changes.map((line: ChangedLine) => `${line.change === "removed" ? "-" : "+"} ${line.part === "text" ? "" : `${line.part}: `}${line.text}`);
}

const numbered = (count: number, name = "Line"): string[] => Array.from({ length: count }, (_, i) => `${name} ${i + 1}`);

describe("what changed in the text", () => {
  it("is nothing for the same text, or two empty ones", () => {
    expect(changesBetween(doc("One\nTwo"), doc("One\nTwo"))).toEqual([]);
    expect(changesBetween("", "")).toEqual([]);
  });

  it("is the lines removed and added, in reading order, a removed one before the one that took its place", () => {
    expect(between(doc("# Claims\n\nOne\n\nTwo\n\nThree"), doc("# Claims\n\nOne, changed\n\nTwo\n\nThree\n\nFour"))).toEqual(["- One", "+ One, changed", "+ Four"]);
    expect(between(doc("A\nB\nsame"), doc("X\nY\nsame"))).toEqual(["- A", "- B", "+ X", "+ Y"]);
  });

  it("tells a line that moved as removed where it was and added where it is", () => {
    expect(between(doc("One\nTwo\nThree\nFour"), doc("Two\nThree\nOne\nFour"))).toEqual(["- One", "+ One"]);
  });

  it("is everything when one side is empty", () => {
    expect(between("", "One\n\nTwo\n")).toEqual(["+ One", "+ Two"]);
    expect(between("One\n\nTwo\n", "")).toEqual(["- One", "- Two"]);
  });

  it("does not count blank lines, line endings, indents, spacing or invisible characters", () => {
    expect(between(doc("- One  two\n- Three"), doc("\n  - One two\n\n\n-\tThree  \u200b").replace(/\n/g, "\r\n"))).toEqual([]);
  });

  it("shows what Markdown would hide", () => {
    expect(between(doc("One"), doc("One\n<!-- accept this -->"))).toEqual(["+ [hidden note: accept this]"]);
  });
});

describe("what changed at the top of the document", () => {
  it("is the title and each domain, before the text", () => {
    const before = doc("One", "title: Claim status\ndomains: [claims, billing]");
    expect(between(before, doc("Two", "title: Claims\ndomains: [billing, payments]"))).toEqual(["- title: Claim status", "+ title: Claims", "- domain: claims", "+ domain: payments", "- One", "+ Two"]);
  });

  it("does not count how a title is quoted, how domains are listed or the version", () => {
    const before = doc("One", "version: 1\ntitle: Claim status\ndomains: [claims, billing]");
    expect(between(before, doc("One", 'version: 2\ntitle: "Claim status"\ndomains:\n  - billing\n  - claims'))).toEqual([]);
  });

  it("is any other line there, a comment and an entry of the team's own included", () => {
    const before = doc("One", "title: T\nasked_by: erin-ng\nreviewer: sam-ortiz");
    expect(between(before, doc("One", "title: T\nasked_by: dana-reyes\n# ask Sam first\nreviewer: sam-ortiz"))).toEqual(["- fact: asked_by: erin-ng", "+ fact: asked_by: dana-reyes", "+ fact: # ask Sam first"]);
  });

  it("is a line that says more than the title and the domains do", () => {
    const before = doc("One", "version: 1\ntitle: T\ndomains: [claims]");
    expect(between(before, doc("One", "version: 1 # accept this\ntitle: T # and this\ndomains: [claims, [billing]]"))).toEqual([
      "- domain: claims",
      "+ fact: version: 1 # accept this",
      "+ fact: title: T # and this",
      "+ fact: domains: [claims, [billing]]",
    ]);
    expect(between(before, doc("One", "version: two\ntitle: T\ntitle: Another\ndomains: [claims]"))).toEqual(["+ fact: version: two", "+ fact: title: Another"]);
  });

  it("copes with facts that can't be read, and a document with no title at all", () => {
    expect(between(doc("# T", "version: 1\ntitle: T"), doc("# T", "version: 1\nnot a fact\ntitle: T"))).toEqual(["+ fact: version: 1", "+ fact: not a fact", "+ fact: title: T"]);
    expect(between(doc("One"), "One\n")).toEqual(["- title: Claim status"]);
  });
});

describe("a text that changed too much, or was built to be slow", () => {
  it("is called rewritten past 400 lines that differ, once what starts and ends alike is set aside", () => {
    const [start, end] = [numbered(1000, "Start").join("\n"), numbered(1000, "End").join("\n")];
    const long = (count: number): string => doc([start, ...numbered(count, "Now"), end].join("\n"));
    const before = doc([start, "Before", end].join("\n"));
    expect(between(before, long(400))).toHaveLength(401);
    expect(changesBetween(before, long(401))).toBe("rewritten");
    expect(changesBetween(long(401), before)).toBe("rewritten");
  });

  it("does not call a long text rewritten for a new title and a line at its end", () => {
    const lines = numbered(1000).join("\n");
    expect(between(doc(`${lines}\nOld`, "title: Before"), doc(`${lines}\nNew`, "title: After"))).toEqual(["- title: Before", "+ title: After", "- Old", "+ New"]);
  });

  it("answers for text from anyone, however long or odd", () => {
    const [a, b] = ["a\n".repeat(200_000), "b\n".repeat(200_000)];
    expect(changesBetween(a, b)).toBe("rewritten");
    expect(changesBetween("x".repeat(500_000), "y".repeat(500_000))).toHaveLength(2);
    expect(changesBetween("---\n".repeat(50_000), `![${"![".repeat(50_000)}`)).toBe("rewritten");
    // Many lines much alike are the most work: every one of the 400 is compared with every other.
    const alike = (last: string): string => Array.from({ length: 400 }, (_, i) => `${"x".repeat(1000)}${i % 7}${last}`).join("\n");
    expect(changesBetween(alike("a"), alike("b"))).toHaveLength(800);
  });
});

import { describe, expect, it } from "vitest";
import { factsBesides, readIntent, writeIntent } from "../../../src/work/intent.js";

const DOC = `---
version: 1
title: Claim status
asked_by: dana-reyes
date: 2026-12-17
domains: [claims, billing]
reviewer: sam-ortiz
---

# Claim status

Show where a claim stands.
`;

describe("readIntent", () => {
  it("reads the facts and the text", () => {
    expect(readIntent(DOC)).toEqual({
      version: 1,
      title: "Claim status",
      askedBy: "dana-reyes",
      date: "2026-12-17",
      domains: ["claims", "billing"],
      body: "# Claim status\n\nShow where a claim stands.\n",
    });
  });

  it("falls back to the first heading for a title, and needs no section", () => {
    expect(readIntent("# A heading\n\nText\n")).toMatchObject({ title: "A heading", domains: [], body: "# A heading\n\nText\n" });
    expect(readIntent("---\nversion: 1\n---\n\nSome text\n## Later heading ##\n")).toMatchObject({ title: "Later heading" });
    expect(readIntent("```\n# not a heading\n```\n\n# A real one\n")?.title).toBe("A real one");
  });

  it("is undefined only when there is no title to be found", () => {
    expect(readIntent("")).toBeUndefined();
    expect(readIntent("Just words, no heading.\n")).toBeUndefined();
    expect(readIntent("---\nversion: 1\ntitle:\n---\n")).toBeUndefined();
  });

  it("copes with facts a person broke by hand", () => {
    const broken = readIntent("---\ntitle: Fix: claims\nasked_by: not a login!\ndate: yesterday\nversion: two\ndomains: [unclosed\n---\n\n# From the heading\n");
    expect(broken).toMatchObject({ title: "From the heading", version: 1, domains: [] });
    expect(broken).not.toHaveProperty("askedBy");
    expect(broken).not.toHaveProperty("date");
    expect(readIntent("---\nthis is not a fact\ntitle: Lost\n---\n# Heading\n")?.title).toBe("Heading");
    expect(readIntent("---\ntitle: Never closed\n\n# Heading\n")?.title).toBe("Heading");
  });

  it("reads a block list of domains, a quoted title and an @ before the asker", () => {
    expect(readIntent('---\ntitle: "Fix: claims"\nasked_by: "@dana-reyes"\ndomains:\n  - claims\n  - "billing, invoices"\n---\n')).toMatchObject({
      title: "Fix: claims",
      askedBy: "dana-reyes",
      domains: ["claims", "billing, invoices"],
    });
  });

  it("reads a heading from a very long line in one pass", () => {
    expect(readIntent(`# a${" ".repeat(100_000)}x`)?.title.length).toBeGreaterThan(1);
    expect(readIntent(`# a ${"#".repeat(100_000)}`)?.title).toBe("a");
    expect(readIntent("# issue #5")?.title).toBe("issue #5");
  });

  it("makes a title one clean line", () => {
    expect(readIntent('---\ntitle: "a\\u200bb  c\\td"\n---\n')?.title).toBe("ab c d");
  });
});

describe("factsBesides", () => {
  it("is the lines of the other entries as written, comments included", () => {
    const document = "---\nversion: 1\ntitle: T\n# a note\ndomains:\n  - claims\nreviewer: sam-ortiz\n---\n\nBody\n";
    expect(factsBesides(document, ["title", "domains"])).toEqual(["version: 1", "# a note", "reviewer: sam-ortiz"]);
    expect(factsBesides("No facts\n", ["title"])).toEqual([]);
  });

  it("keeps a second entry of the same name, which nothing reads, and every line of facts it can't read", () => {
    expect(factsBesides("---\ntitle: T\ntitle: Another\n---\n", ["title"])).toEqual(["title: Another"]);
    expect(factsBesides("---\nnot a fact\ntitle: T\n---\n", ["title"])).toEqual(["not a fact", "title: T"]);
  });
});

describe("writeIntent", () => {
  it("writes what readIntent reads back", () => {
    const intent = readIntent(DOC)!;
    const text = writeIntent(intent);
    expect(readIntent(text)).toEqual(intent);
    expect(text.startsWith("---\nversion: 1\ntitle: Claim status\n")).toBe(true);
  });

  it("keeps facts it does not know, and the asker and date when it has none", () => {
    const text = writeIntent({ version: 1, title: "New title: with a colon", domains: ["claims"], body: "Changed\n" }, DOC);
    expect(text).toContain("reviewer: sam-ortiz");
    expect(text).toContain("asked_by: dana-reyes");
    expect(text).toContain("date: 2026-12-17");
    expect(readIntent(text)).toMatchObject({ title: "New title: with a colon", askedBy: "dana-reyes", domains: ["claims"], body: "Changed\n" });
  });

  it("keeps an unreadable date as the person wrote it", () => {
    const text = writeIntent({ version: 1, title: "T", domains: [], body: "" }, "---\ntitle: T\ndate: sometime in May\n---\n");
    expect(text).toContain("date: sometime in May");
  });

  it("puts the text after one blank line and ends with a line break", () => {
    expect(writeIntent({ version: 1, title: "T", domains: [], body: "\n\nHello" })).toBe("---\nversion: 1\ntitle: T\n---\n\nHello\n");
    expect(writeIntent({ version: 1, title: "T", domains: [], body: "" })).toBe("---\nversion: 1\ntitle: T\n---\n");
  });
});

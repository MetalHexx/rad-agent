import { describe, expect, it } from "vitest";
import { readIntent, withoutTopBlock, writeIntent } from "../../../src/work/intent.js";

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

  it("reads an asker whose GitHub name has an underscore", () => {
    expect(readIntent("---\ntitle: Claim status\nasked_by: jane_acme\n---\n\n# Claim status\n")).toMatchObject({ askedBy: "jane_acme" });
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

/** The top block as the agent is shown it, and may save it back with the text. */
const COPY = "---\nversion: 1\ntitle: Claim status\nasked_by: dana-reyes\ndate: 2026-12-17\n---\n";

describe("withoutTopBlock", () => {
  it("removes a copy of the top block at the start of the text, and nothing else", () => {
    expect(withoutTopBlock(`${COPY}\n# Claim status\n\nText.\n`)).toBe("\n# Claim status\n\nText.\n");
  });

  it("removes it after blank lines, and a copy that is written with Windows line breaks", () => {
    expect(withoutTopBlock(`\n \n${COPY}Text.\n`)).toBe("Text.\n");
    expect(withoutTopBlock("---\r\nversion: 1\r\ntitle: T\r\n---\r\n\r\nText.\r\n")).toBe("\r\nText.\r\n");
  });

  it("removes every copy that stands at the start, so that doing it again changes nothing", () => {
    const once = withoutTopBlock(`${COPY}${COPY}\nText.\n`);
    expect(once).toBe("\nText.\n");
    expect(withoutTopBlock(once)).toBe(once);
  });

  it("leaves a text that has no top block exactly as it is", () => {
    for (const text of ["", "Text.\n", "\n\n# Title\n\nText.\n", "version: 1\ntitle: T\n", "No rule here\n---\nversion: 1\n---\n"]) expect(withoutTopBlock(text)).toBe(text);
  });

  it("leaves a rule, a block that is not facts, an empty one and one that is never closed", () => {
    for (const text of [
      "---\n\nSome words, then a rule.\n\n---\nMore.\n",
      "---\nA line of prose, not a fact.\n---\nMore.\n",
      "---\n---\nMore.\n",
      "---\nversion: 1\ntitle: T\n\nNever closed.\n",
    ]) expect(withoutTopBlock(text)).toBe(text);
  });
});

describe("writeIntent, given the whole document as the text", () => {
  it("writes the top block once, from the title and the document it replaces, never from the copy", () => {
    const copy = "---\nversion: 1\ntitle: A title the agent changed in the copy\nasked_by: someone-else\ndate: 2020-01-01\ntested_by: nobody\n---\n";
    const text = writeIntent({ version: 1, title: "Claim status, revised", domains: [], body: `${copy}\nNew text.\n` }, DOC);
    expect(text.match(/^version: /gm)).toHaveLength(1);
    expect(text).toContain("title: Claim status, revised");
    expect(text).toContain("asked_by: dana-reyes");
    expect(text).toContain("date: 2026-12-17");
    expect(text).toContain("reviewer: sam-ortiz");
    expect(text).not.toMatch(/someone-else|2020-01-01|nobody|changed in the copy/);
    expect(readIntent(text)).toMatchObject({ title: "Claim status, revised", askedBy: "dana-reyes", body: "New text.\n" });
  });

  it("writes what it wrote before for a text that has no top block, and the same again when the result is written again", () => {
    const intent = { version: 1, title: "T", domains: [], body: "Hello\n" };
    const text = writeIntent(intent);
    expect(text).toBe("---\nversion: 1\ntitle: T\n---\n\nHello\n");
    expect(writeIntent({ ...intent, body: text })).toBe(text);
  });
});

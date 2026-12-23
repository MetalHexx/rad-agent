import { describe, expect, it } from "vitest";
import { branchOf, documentPathOf, folderOf, idFor, idOfBranch, idOfTreePath, isWorkId, parseId, shortTitle } from "../../../src/work/id.js";

describe("shortTitle", () => {
  it("is lower-case ASCII words joined by dashes, accents removed", () => {
    expect(shortTitle("Claim  Status: Check-in!")).toBe("claim-status-check-in");
    expect(shortTitle("Cr\u00e9ation d'un d\u00e9p\u00f4t \u00c0 la fa\u00e7on de Stra\u00dfe")).toBe("creation-d-un-depot-a-la-facon-de-strasse");
  });

  it("is `intent` when nothing is left", () => {
    expect(shortTitle("")).toBe("intent");
    expect(shortTitle("???  \u2603 \u4e2d\u6587")).toBe("intent");
  });

  it("is at most 48 characters, cut between words", () => {
    const short = shortTitle("Let customers see exactly where their claim stands without calling anyone");
    expect(short.length).toBeLessThanOrEqual(48);
    expect(short).toBe("let-customers-see-exactly-where-their-claim");
    expect(short.endsWith("-")).toBe(false);
  });

  it("cuts a single word that is longer than that where it stands", () => {
    expect(shortTitle("x".repeat(80))).toBe("x".repeat(48));
  });
});

describe("where an item lives", () => {
  const id = "2026-12-17-claim-status";

  it("derives the folder, the document and the branch from the id", () => {
    expect(folderOf(id)).toBe("work/2026/2026-12-17-claim-status/");
    expect(documentPathOf(id)).toBe("work/2026/2026-12-17-claim-status/intent.md");
    expect(branchOf(id)).toBe("work/2026-12-17-claim-status");
  });

  it("numbers a title that is taken", () => {
    const at = new Date("2026-12-17T23:59:00Z");
    expect(idFor(at, "Claim status")).toBe(id);
    expect(idFor(at, "Claim status", 3)).toBe("2026-12-17-claim-status-3");
    expect(parseId(idFor(at, "Claim status", 3))).toEqual({ day: "2026-12-17", year: "2026" });
  });

  it("takes an id from GitHub only when it matches", () => {
    for (const bad of ["", "claim-status", "2026-13-01-x", "2026-02-30-x", "2026-12-17-", "2026-12-17-Claim", "2026-12-17-a--b", "2026-12-17-a/b", "2026-12-17-..", `2026-12-17-${"a".repeat(80)}`]) {
      expect(isWorkId(bad), bad).toBe(false);
    }
    expect(isWorkId(id)).toBe(true);
    expect(() => folderOf("../x")).toThrow();
  });

  it("knows a work item's branch and document by name", () => {
    expect(idOfBranch("work/2026-12-17-claim-status")).toBe(id);
    for (const other of ["feature/x", "work/x", "work/2026-12-17-a/b", "2026-12-17-claim-status", "work/"]) expect(idOfBranch(other)).toBeUndefined();
    expect(idOfTreePath("2026/2026-12-17-claim-status/intent.md")).toBe(id);
    for (const other of ["2025/2026-12-17-claim-status/intent.md", "2026/2026-12-17-claim-status/notes.md", "2026/x/intent.md", "intent.md"]) expect(idOfTreePath(other)).toBeUndefined();
  });
});

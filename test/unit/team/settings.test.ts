import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadTeamSettings, readSeen, writeSeen } from "../../../src/team/settings.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "team-settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadTeamSettings", () => {
  it("has no repo until one is set", () => {
    expect(loadTeamSettings(dir)).toEqual({ problems: [] });
  });

  it("reads the repo", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ repo: "Acme/team" }));
    expect(loadTeamSettings(dir)).toEqual({ repo: "Acme/team", problems: [] });
  });

  it.each(["not a repo", "a/b/c", "x/..", 5])("rejects %j with one problem and stays unconnected", (value) => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ repo: value }));
    const result = loadTeamSettings(dir);
    expect(result.repo).toBeUndefined();
    expect(result.problems).toHaveLength(1);
  });
});

describe("the last look at the shared repo", () => {
  const seen = { repo: "Acme/team", login: "dana-reyes", productOwner: true, mainBranch: "trunk" };

  it("is read back for the same repo, ignoring case, and for no other", () => {
    writeSeen(join(dir, "nested"), seen);
    expect(readSeen(join(dir, "nested"), "acme/TEAM")).toEqual(seen);
    expect(readSeen(join(dir, "nested"), "acme/other")).toBeUndefined();
  });

  it("is undefined when missing or damaged", () => {
    expect(readSeen(dir, "Acme/team")).toBeUndefined();
    writeFileSync(join(dir, "seen.json"), "{ nope");
    expect(readSeen(dir, "Acme/team")).toBeUndefined();
    writeFileSync(join(dir, "seen.json"), JSON.stringify({ ...seen, mainBranch: "" }));
    expect(readSeen(dir, "Acme/team")).toBeUndefined();
    writeFileSync(join(dir, "seen.json"), JSON.stringify({ ...seen, productOwner: "yes" }));
    expect(readSeen(dir, "Acme/team")).toBeUndefined();
  });

  it("never throws when it cannot write", () => {
    const blocker = join(dir, "file");
    writeFileSync(blocker, "x");
    expect(() => writeSeen(join(blocker, "inside"), seen)).not.toThrow();
    mkdirSync(join(dir, "seen.json"));
    expect(() => writeSeen(dir, seen)).not.toThrow();
    expect(readFileSync(blocker, "utf8")).toBe("x");
  });
});

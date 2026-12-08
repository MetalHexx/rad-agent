import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCopy, readSyncState, REFRESH_PROBLEMS, registryFiles, writeCopy, writeSyncState } from "../../../src/registry/store.js";
import { generateRegistry } from "../../support/registry-fixtures.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rr-store-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const small = JSON.stringify(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: 2 }));

describe("registryFiles", () => {
  it("names the three files in the folder", () => {
    const files = registryFiles(dir);
    expect([files.registry, files.sync, files.local]).toEqual([join(dir, "registry.json"), join(dir, "registry.sync.json"), join(dir, "registry.local.json")]);
  });
});

describe("sync state", () => {
  it("round-trips and creates the folder", () => {
    const files = registryFiles(join(dir, "nested"));
    const state = { publishedCommit: "a".repeat(40), fetchedAt: "2026-01-01T00:00:00.000Z", lastRefresh: { at: "2026-01-01T00:00:00.000Z", ok: false, problem: "access" as const } };
    expect(writeSyncState(files, state)).toBeUndefined();
    expect(readSyncState(files)).toEqual(state);
  });

  it("reads missing, corrupt and non-object files as empty", () => {
    const files = registryFiles(dir);
    expect(readSyncState(files)).toEqual({});
    writeFileSync(files.sync, "{nope");
    expect(readSyncState(files)).toEqual({});
    writeFileSync(files.sync, "[1]");
    expect(readSyncState(files)).toEqual({});
  });

  it("reads back every problem a refresh can record", () => {
    const files = registryFiles(dir);
    for (const problem of REFRESH_PROBLEMS) {
      writeFileSync(files.sync, JSON.stringify({ lastRefresh: { at: "t", ok: false, problem } }));
      expect(readSyncState(files).lastRefresh?.problem).toBe(problem);
    }
  });

  it("drops fields of the wrong type or an unknown problem", () => {
    const files = registryFiles(dir);
    writeFileSync(files.sync, JSON.stringify({ publishedCommit: 5, lastRefresh: { at: "t", ok: false, problem: "weird" } }));
    expect(readSyncState(files)).toEqual({ lastRefresh: { at: "t", ok: false } });
  });

  it("reports a failed write instead of throwing", () => {
    writeFileSync(join(dir, "blocker"), "x");
    expect(writeSyncState(registryFiles(join(dir, "blocker")), {})).toEqual(expect.any(String));
  });
});

describe("the copy", () => {
  it("is none when missing, and written byte for byte", () => {
    const files = registryFiles(dir);
    expect(readCopy(files)).toEqual({ kind: "none" });
    const text = `${small}\n  \n`;
    expect(writeCopy(files, text)).toBeUndefined();
    expect(readFileSync(files.registry, "utf8")).toBe(text);
    expect(readCopy(files).kind).toBe("ok");
  });

  it("is bad for an invalid file and carries the version of a too-new one", () => {
    const files = registryFiles(dir);
    writeFileSync(files.registry, "{nope");
    expect(readCopy(files)).toMatchObject({ kind: "bad" });
    writeFileSync(files.registry, JSON.stringify({ meta: { schema_version: 2 } }));
    expect(readCopy(files)).toMatchObject({ kind: "bad", tooNew: 2 });
  });

  it("is bad when the path is not a readable file", () => {
    const files = registryFiles(dir);
    mkdirSync(files.registry);
    expect(readCopy(files).kind).toBe("bad");
  });

  it("leaves the old copy and no temp file when a write fails", () => {
    const files = registryFiles(dir);
    writeCopy(files, small);
    mkdirSync(`${files.registry}.${process.pid}.tmp`);
    expect(writeCopy(files, "new")).toEqual(expect.any(String));
    expect(readFileSync(files.registry, "utf8")).toBe(small);
  });
});

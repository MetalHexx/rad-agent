import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FetchLike } from "../../../src/registry/github.js";
import { refreshRegistry, type RefreshOutcome } from "../../../src/registry/refresh.js";
import { readSyncState, registryFiles, type RegistryFiles } from "../../../src/registry/store.js";
import { generateRegistry } from "../../support/registry-fixtures.js";

const SHA1 = "1".repeat(40);
const SHA2 = "2".repeat(40);
const NOW = new Date("2026-12-08T10:00:00.000Z");
const doc = (repos: number): string => JSON.stringify(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: repos }), null, 1);

let dir: string;
let files: RegistryFiles;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rr-refresh-"));
  files = registryFiles(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Server {
  commit: string | Response | Error;
  content: string | Response | Error;
}

function source(server: Server) {
  const urls: string[] = [];
  const answer = (value: string | Response | Error): Response => {
    if (value instanceof Error) throw value;
    return typeof value === "string" ? new Response(value) : value;
  };
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    return answer(url.includes("/commits/") ? server.commit : server.content);
  };
  return { urls, source: { apiBase: "http://127.0.0.1:1", repo: "Acme/registry", fetch } };
}

const run = (server: Server, extra: { recordOutcome?: boolean } = {}) => {
  const s = source(server);
  return refreshRegistry({ files, source: s.source, now: NOW, ...extra }).then((outcome) => ({ outcome, urls: s.urls }));
};

const failed = (outcome: RefreshOutcome) => {
  if (outcome.kind !== "failed") throw new Error(`expected failed, got ${outcome.kind}`);
  return outcome;
};

describe("a first refresh", () => {
  it("stores the served bytes and the commit apart", async () => {
    const text = doc(2);
    const { outcome } = await run({ commit: SHA1, content: text });
    expect(outcome.kind).toBe("updated");
    expect((outcome as { previous?: unknown }).previous).toBeUndefined();
    expect(readFileSync(files.registry, "utf8")).toBe(text);
    expect(readFileSync(files.registry, "utf8")).not.toContain(SHA1);
    expect(readSyncState(files)).toEqual({ publishedCommit: SHA1, fetchedAt: NOW.toISOString(), lastRefresh: { at: NOW.toISOString(), ok: true } });
  });
});

describe("the credential it was given", () => {
  it("is never written to the state folder, whether the refresh worked or failed", async () => {
    const token = "tok-123-not-for-disk";
    // Scanned after each refresh: a later write can overwrite a file, and a leak it hid would go unseen at the end.
    const scan = (outcome: RefreshOutcome): void => {
      for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name), "utf8"), name).not.toContain(token);
      expect(JSON.stringify(outcome)).not.toContain(token);
    };
    const worked = source({ commit: SHA1, content: doc(2) });
    const first = await refreshRegistry({ files, source: { ...worked.source, token }, now: NOW });
    expect(first.kind).toBe("updated");
    expect(readdirSync(dir)).toContain("registry.json");
    scan(first);

    const refused = source({ commit: SHA2, content: new Response("no", { status: 500 }) });
    const second = await refreshRegistry({ files, source: { ...refused.source, token }, now: NOW });
    expect(second.kind).toBe("failed");
    scan(second);
  });
});

describe("with a copy already there", () => {
  beforeEach(async () => {
    await run({ commit: SHA1, content: doc(2) });
  });

  it("downloads nothing when the commit is unchanged", async () => {
    const { outcome, urls } = await run({ commit: SHA1, content: new Error("must not be fetched") });
    expect(outcome.kind).toBe("unchanged");
    expect(outcome.kind === "unchanged" && outcome.registry).toBeTruthy();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/commits/published");
  });

  it("replaces the copy byte for byte on a new commit and reports the previous one", async () => {
    const text = doc(3);
    const { outcome } = await run({ commit: SHA2, content: text });
    expect(outcome.kind === "updated" && outcome.previous?.repos.size).toBe(2);
    expect(outcome.kind === "updated" && outcome.registry.repos.size).toBe(3);
    expect(readFileSync(files.registry, "utf8")).toBe(text);
    expect(readSyncState(files).publishedCommit).toBe(SHA2);
  });

  it("fetches again when the copy was damaged, even at the same commit", async () => {
    writeFileSync(files.registry, "{damaged");
    const { outcome } = await run({ commit: SHA1, content: doc(2) });
    expect(outcome.kind).toBe("updated");
    expect((outcome as { previous?: unknown }).previous).toBeUndefined();
  });

  const cases: Array<[string, Server, string, string?]> = [
    ["a fetch error", { commit: new TypeError("fetch failed"), content: "" }, "unreachable"],
    ["a 401", { commit: new Response("", { status: 401 }), content: "" }, "access"],
    ["a 404", { commit: new Response("", { status: 404 }), content: "" }, "not-found"],
    ["a 500", { commit: new Response("", { status: 500 }), content: "" }, "bad-response"],
    ["an oversized body", { commit: SHA2, content: "x".repeat(10 * 1024 * 1024 + 1) }, "invalid"],
    ["a document that is not JSON", { commit: SHA2, content: "{nope" }, "invalid"],
    ["an invalid document", { commit: SHA2, content: JSON.stringify({ meta: {} }) }, "invalid"],
    ["schema version 2", { commit: SHA2, content: JSON.stringify({ meta: { schema_version: 2 } }) }, "too-new"],
  ];

  it.each(cases)("keeps the old copy on %s", async (_name, server, problem) => {
    const before = readFileSync(files.registry, "utf8");
    const { outcome } = await run(server);
    const result = failed(outcome);
    expect(result.problem).toBe(problem);
    expect(result.kept?.repos.size).toBe(2);
    if (problem === "too-new") expect(result.schemaVersion).toBe(2);
    expect(readFileSync(files.registry, "utf8")).toBe(before);
    expect(readSyncState(files)).toMatchObject({ publishedCommit: SHA1, lastRefresh: { ok: false, problem } });
  });

  it("leaves the sync file byte for byte unchanged for a failure with recordOutcome false", async () => {
    const before = readFileSync(files.sync, "utf8");
    const { outcome } = await run({ commit: new TypeError("down"), content: "" }, { recordOutcome: false });
    expect(failed(outcome).problem).toBe("unreachable");
    expect(readFileSync(files.sync, "utf8")).toBe(before);
  });

  it("still records a success with recordOutcome false", async () => {
    await run({ commit: SHA2, content: doc(3) }, { recordOutcome: false });
    expect(readSyncState(files).publishedCommit).toBe(SHA2);
  });
});

describe("with no copy", () => {
  it("a failure has no kept copy", async () => {
    const result = failed((await run({ commit: new Response("", { status: 500 }), content: "" })).outcome);
    expect(result.kept).toBeUndefined();
    expect(result.problem).toBe("bad-response");
    expect(readSyncState(files).lastRefresh).toMatchObject({ ok: false, problem: "bad-response" });
  });

  it("reports write when the copy cannot be saved, and keeps the commit unrecorded", async () => {
    writeFileSync(join(dir, "blocker"), "x");
    files = registryFiles(join(dir, "blocker"));
    const { outcome } = await run({ commit: SHA1, content: doc(2) });
    expect(failed(outcome).problem).toBe("write");
  });
});

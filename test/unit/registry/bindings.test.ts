import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindingStatus, readBindings, type BindingsFile } from "../../../src/registry/bindings.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { makeGitRepo, smallRegistries, toRegistry } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-bindings-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const index = indexRegistry(toRegistry(smallRegistries.uses));
const bindingTo = (path: string): BindingsFile => ({ bindings: { "pay-api": { path, boundAt: "2026-12-06T02:55:06Z" } } });

describe("readBindings", () => {
  it("treats a missing file as empty", () => {
    expect(readBindings(join(temp, "bindings.json"))).toEqual({ ok: true, file: { bindings: {} } });
  });

  it("reads the written shape", () => {
    const file = join(temp, "bindings.json");
    const content = bindingTo("/work/pay-api");
    writeFileSync(file, JSON.stringify(content));
    expect(readBindings(file)).toEqual({ ok: true, file: content });
  });

  it("reports an unusable file as a problem", () => {
    const file = join(temp, "bindings.json");
    for (const text of ["{nope", "[]", '{"bindings":[]}', '{"bindings":{"a":{"path":1}}}']) {
      writeFileSync(file, text);
      expect(readBindings(file)).toMatchObject({ ok: false });
    }
    expect(readBindings(temp)).toMatchObject({ ok: false });
  });
});

describe("bindingStatus", () => {
  it("is bound while the folder still has the repo's remote, ignoring case", () => {
    const folder = makeGitRepo(join(temp, "pay"), { origin: "git@github.com:ACME/Pay-Api.git" });
    expect(bindingStatus(index, "pay-api", bindingTo(folder))).toEqual({ kind: "bound", path: folder });
  });

  it("is stale when the folder is gone", () => {
    const gone = join(temp, "gone");
    expect(bindingStatus(index, "pay-api", bindingTo(gone))).toEqual({ kind: "stale", path: gone, why: "missing" });
  });

  it("is stale when the folder is a different repo or not a repo", () => {
    const other = makeGitRepo(join(temp, "other"), { origin: "https://github.com/acme/ledger" });
    expect(bindingStatus(index, "pay-api", bindingTo(other))).toMatchObject({ kind: "stale", why: "different-repo" });
    const plain = join(temp, "plain");
    mkdirSync(plain);
    expect(bindingStatus(index, "pay-api", bindingTo(plain))).toMatchObject({ kind: "stale", why: "different-repo" });
  });

  it("is unbound without a binding, and for an unknown repo", () => {
    expect(bindingStatus(index, "ledger", bindingTo(temp))).toEqual({ kind: "unbound" });
    expect(bindingStatus(index, "nope", bindingTo(temp))).toEqual({ kind: "unbound" });
  });
});

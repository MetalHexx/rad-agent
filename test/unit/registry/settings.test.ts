import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRepoRegistrySettings, registryFromAddress, repoRegistrySettingsSpec } from "../../../src/registry/settings.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rr-settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (value: unknown): void => writeFileSync(join(dir, "settings.json"), JSON.stringify(value));

describe("loadRepoRegistrySettings", () => {
  it("defaults to near, 20 siblings and no registry", () => {
    const { settings, problems } = loadRepoRegistrySettings(dir);
    expect(settings).toEqual({ syncSuccessNotice: "near", domainSiblingLimit: 20 });
    expect(problems).toEqual([]);
  });

  it("reads accepted values", () => {
    write({ registry: "Acme/registry.v2", syncSuccessNotice: "off", domainSiblingLimit: 0 });
    expect(loadRepoRegistrySettings(dir).settings).toEqual({ registry: "Acme/registry.v2", syncSuccessNotice: "off", domainSiblingLimit: 0 });
  });

  it.each([
    ["registry", "not a repo"],
    ["registry", "a/b/c"],
    ["registry", "owner/.."],
    ["registry", "owner/."],
    ["registry", 5],
    ["syncSuccessNotice", "loud"],
    ["domainSiblingLimit", 101],
    ["domainSiblingLimit", 2.5],
    ["domainSiblingLimit", "20"],
  ])("rejects %s = %j with one problem and the default", (key, value) => {
    write({ [key]: value });
    const { settings, problems } = loadRepoRegistrySettings(dir);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`"${key}" must be ${repoRegistrySettingsSpec[key]!.expects}`);
    expect(settings.registry).toBeUndefined();
    expect(settings.syncSuccessNotice).toBe("near");
    expect(settings.domainSiblingLimit).toBe(20);
  });

  it("gives every key an expects phrase", () => {
    for (const entry of Object.values(repoRegistrySettingsSpec)) expect(entry.expects).toBeTruthy();
  });
});

describe("registryFromAddress", () => {
  it.each([
    ["Acme/registry", "Acme/registry"],
    ["https://github.com/Acme/registry", "Acme/registry"],
    ["http://github.com/Acme/registry", "Acme/registry"],
    ["https://www.github.com/Acme/registry", "Acme/registry"],
    ["github.com/Acme/registry", "Acme/registry"],
    ["www.github.com/Acme/registry", "Acme/registry"],
    ["HTTPS://GitHub.com/Acme/registry", "Acme/registry"],
    ["https://github.com/Acme/registry/", "Acme/registry"],
    ["https://github.com/Acme/registry.git", "Acme/registry"],
    ["https://github.com/Acme/registry.git/", "Acme/registry"],
    ["git@github.com:Acme/registry.git", "Acme/registry"],
    ["git@github.com:Acme/registry", "Acme/registry"],
    ["https://github.com/Acme/registry.v2", "Acme/registry.v2"],
    ["https://github.com/MetalHexx/rad-repo-registry", "MetalHexx/rad-repo-registry"],
  ])("reduces %s to %s, keeping the case as typed", (typed, expected) => {
    expect(registryFromAddress(typed)).toBe(expected);
  });

  it.each([
    "not a repo",
    "a/b/c",
    "https://github.com/Acme",
    "https://github.com/Acme/..",
    "https://github.com/Acme/../",
    "git@github.com:Acme/.",
    "https://github.com/Acme/registry/tree/main",
    "https://github.com/Acme/registry?tab=readme",
    "https://github.com/Acme/registry#readme",
    "https://gitlab.com/Acme/registry",
    "https://example.com/github.com/Acme/registry",
    "git@gitlab.com:Acme/registry.git",
    "ssh://git@github.com/Acme/registry",
    "https://github.com/Acme/regis try",
    "",
  ])("returns %j unchanged, so the setting's own check still refuses it", (typed) => {
    expect(registryFromAddress(typed)).toBe(typed);
    if (typed !== "") expect(repoRegistrySettingsSpec["registry"]!.accepts(typed)).toBe(false);
  });

  it("always gives something the setting accepts for an address it reads", () => {
    for (const typed of ["https://github.com/Acme/registry.git", "git@github.com:Acme/registry.git", "github.com/Acme/registry/"]) {
      expect(repoRegistrySettingsSpec["registry"]!.accepts(registryFromAddress(typed))).toBe(true);
    }
  });
});

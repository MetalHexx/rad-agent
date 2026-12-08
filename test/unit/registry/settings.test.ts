import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRepoRegistrySettings, repoRegistrySettingsSpec } from "../../../src/registry/settings.js";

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

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_LISTED, checkDomains, productAreasText, registryDomains } from "../../../src/work/domains.js";
import { smallRegistries } from "../../support/registry-fixtures.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "work-domains-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the registry's product areas", () => {
  it("are none when no registry is connected, even if a copy is lying there", () => {
    writeFileSync(join(dir, "registry.json"), JSON.stringify(smallRegistries.uses));
    expect(registryDomains(dir)).toBeUndefined();
  });

  it("are none when the copy is missing or broken", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ registry: "Acme/registry" }));
    expect(registryDomains(dir)).toBeUndefined();
    writeFileSync(join(dir, "registry.json"), "{ not json");
    expect(registryDomains(dir)).toBeUndefined();
  });

  it("are the domains of the local copy, sorted", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ registry: "Acme/registry" }));
    writeFileSync(join(dir, "registry.json"), JSON.stringify(smallRegistries.uses));
    expect(registryDomains(dir)).toEqual(["acme", "payments", "storefront"]);
  });

  it("are listed forty at most, with how many were left out", () => {
    const names = Array.from({ length: 55 }, (_, i) => `area-${String(i).padStart(2, "0")}`);
    const text = productAreasText(names);
    expect(text).toContain(names[MAX_LISTED - 1]!);
    expect(text).not.toContain(names[MAX_LISTED]!);
    expect(text).toContain("and 15 more");
  });
});

describe("checking domains", () => {
  const known = ["payments", "storefront", "claims-intake"];

  it("matches names whatever the case and keeps the registry's spelling", () => {
    expect(checkDomains(["Payments", "payments", "STOREFRONT"], known)).toEqual({ domains: ["payments", "storefront"], unknown: [] });
  });

  it("names the unknown ones with the close ones", () => {
    const checked = checkDomains(["payment", "claims", "weather"], known);
    expect(checked.domains).toEqual([]);
    expect(checked.unknown).toEqual([
      { name: "payment", close: ["payments"] },
      { name: "claims", close: ["claims-intake"] },
      { name: "weather", close: [] },
    ]);
  });
});

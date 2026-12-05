import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("../../src", import.meta.url));

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return tsFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

describe("host boundary", () => {
  it("only pi-runtime.ts imports pi at runtime", () => {
    const valueImport = /(?:^|\n)\s*(?:import|export)(?!\s+type\b)[^;]*?from\s+["']@earendil-works\/|import\(\s*["']@earendil-works\//;
    const offenders = tsFiles(srcDir)
      .filter((file) => relative(srcDir, file).split(sep).join("/") !== "host/pi-runtime.ts")
      .filter((file) => valueImport.test(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file));
    expect(offenders).toEqual([]);
  });

  it("never imports undici statically, so the launch path does not pay to load it", () => {
    const staticImport = /(?:^|\n)\s*(?:import|export)(?!\s+type\b)[^;]*?from\s+["']undici["']|(?:^|\n)\s*import\s+["']undici["']/;
    const offenders = tsFiles(srcDir)
      .filter((file) => staticImport.test(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file));
    expect(offenders).toEqual([]);
  });
});

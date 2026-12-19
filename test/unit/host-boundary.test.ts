import { existsSync, readFileSync, readdirSync } from "node:fs";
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

/** Folders that must not mention pi at all, so they work with any host and any theme. */
const PI_FREE_DIRS = ["tui-components", "settings", "registry", "github", "team", "work"];

const PI = String.raw`["']@earendil-works\/`;

/**
 * Every spelling of loading pi at runtime that a regex can see: `import x from`, `import "..."`,
 * `export ... from`, a dynamic `import("...")`, `require("...")`, and `createRequire` itself (it exists only to
 * load modules by a name this test cannot read). A type-only import is erased by the compiler and is allowed.
 * What it cannot see is a specifier held in a variable, which is why `pi-runtime.ts` is the one file allowed to do it.
 */
const PI_RUNTIME_LOAD = new RegExp(
  [
    String.raw`(?:^|\n)\s*(?:import|export)(?!\s+type\b)[^;]*?\bfrom\s+${PI}`,
    String.raw`(?:^|\n)\s*import\s+${PI}`,
    String.raw`\bimport\(\s*${PI}`,
    String.raw`\brequire\(\s*${PI}`,
    String.raw`\bcreateRequire\b`,
  ].join("|"),
);

const OFFENDING = {
  "a named import": `import { main } from "@earendil-works/pi-coding-agent";`,
  "a default import": `import pi from '@earendil-works/pi-tui';`,
  "a side-effect import": `import "@earendil-works/pi-coding-agent";`,
  "a multi-line import": `import {\n  main,\n  VERSION,\n} from "@earendil-works/pi-coding-agent";`,
  "an import with an inline type specifier, which still loads the package": `import { type A } from "@earendil-works/pi-coding-agent";`,
  "a re-export": `export { main } from "@earendil-works/pi-coding-agent";`,
  "an export-star": `export * from "@earendil-works/pi-tui";`,
  "a dynamic import": `const pi = await import("@earendil-works/pi-coding-agent");`,
  "a require call": `const pi = require("@earendil-works/pi-coding-agent");`,
  "createRequire": `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);`,
};

const ALLOWED = {
  "a type-only import": `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";`,
  "a multi-line type-only import": `import type {\n  A,\n  B,\n} from "@earendil-works/pi-coding-agent";`,
  "a type-only re-export": `export type { A } from "@earendil-works/pi-tui";`,
  "a commented-out import": `// import { main } from "@earendil-works/pi-coding-agent";`,
  "the package name in a string": `const docs = "see @earendil-works/pi-tui for details";`,
  "an ordinary import": `import { join } from "node:path";`,
};

describe("host boundary", () => {
  describe("the pattern that detects a runtime load of pi", () => {
    for (const [name, source] of Object.entries(OFFENDING)) {
      it(`flags ${name}`, () => expect(PI_RUNTIME_LOAD.test(source)).toBe(true));
    }
    for (const [name, source] of Object.entries(ALLOWED)) {
      it(`allows ${name}`, () => expect(PI_RUNTIME_LOAD.test(source)).toBe(false));
    }
  });

  it("only pi-runtime.ts loads pi at runtime", () => {
    const offenders = tsFiles(srcDir)
      .filter((file) => relative(srcDir, file).split(sep).join("/") !== "host/pi-runtime.ts")
      .filter((file) => PI_RUNTIME_LOAD.test(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file));
    expect(offenders).toEqual([]);
  });

  for (const name of PI_FREE_DIRS) {
    it(`keeps src/${name} free of pi altogether, even type-only`, () => {
      const dir = join(srcDir, name);
      const offenders = (existsSync(dir) ? tsFiles(dir) : [])
        .filter((file) => readFileSync(file, "utf8").includes("@earendil-works/"))
        .map((file) => relative(srcDir, file));
      expect(offenders).toEqual([]);
    });
  }

  it("keeps recognition to reading files: nothing that recognises a folder can start a process", () => {
    const recognition = ["location", "recognize", "bindings", "identity", "tree"].map((name) => join(srcDir, "registry", `${name}.ts`));
    // An allow-list, so a new import of anything that can reach a process (`./run.js`, `./bind.js`, `./credentials.js`,
    // `node:child_process`) is caught however it is reached.
    const allowed = new Set(["node:fs", "node:path", "./location.js", "./identity.js", "./model.js", "./tree.js", "./bindings.js", "./recognize.js"]);
    const specifier = /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g;
    const offenders = recognition.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(specifier)]
        .map((match) => match[1]!)
        .filter((name) => !allowed.has(name))
        .map((name) => `${relative(srcDir, file)} imports ${name}`),
    );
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

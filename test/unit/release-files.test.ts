import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assetFileName, TARGETS } from "../../src/layout.js";
import {
  APP_FILES,
  findPlatformSpecificPackages,
  nodeArchiveName,
  releaseJson,
  releaseJsonText,
  sha256SumsText,
  unixLauncher,
  unixNpmWrapper,
  windowsLauncher,
} from "../../scripts/lib/release-files.mjs";

describe("APP_FILES", () => {
  it("stages the product and brand data next to dist, and every file exists at the repo root", () => {
    expect(APP_FILES).toEqual(expect.arrayContaining(["package.json", "package-lock.json", "product.json", "brand.json"]));
    for (const file of APP_FILES) expect(existsSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)))).toBe(true);
  });
});

describe("sha256SumsText", () => {
  it("writes sorted `<hex>  <file>` lines with LF endings", () => {
    const text = sha256SumsText([
      { file: "rad-agent-windows-x64.zip", sha256: "b".repeat(64) },
      { file: "rad-agent-linux-x64.tar.gz", sha256: "a".repeat(64) },
    ]);
    expect(text).toBe(`${"a".repeat(64)}  rad-agent-linux-x64.tar.gz\n${"b".repeat(64)}  rad-agent-windows-x64.zip\n`);
  });
});

describe("releaseJson", () => {
  const input = {
    version: "0.1.0",
    name: "Rad Agent",
    pi: "1.8.0",
    node: "26.14.0",
    commit: "abc123",
    assets: [
      { target: "windows-x64", file: "rad-agent-windows-x64.zip", sha256: "2" },
      { target: "linux-x64", file: "rad-agent-linux-x64.tar.gz", sha256: "1" },
    ],
  };

  it("puts version first and keys assets by target", () => {
    const object = releaseJson(input);
    expect(Object.keys(object)).toEqual(["version", "name", "pi", "node", "commit", "assets"]);
    expect(object.assets).toEqual({
      "linux-x64": { file: "rad-agent-linux-x64.tar.gz", sha256: "1" },
      "windows-x64": { file: "rad-agent-windows-x64.zip", sha256: "2" },
    });
  });

  it("keeps version on the first content line of the pretty-printed text", () => {
    expect(releaseJsonText(input).split("\n")[1]).toBe('  "version": "0.1.0",');
  });
});

describe("names", () => {
  it("maps every target to its Node archive and to an asset name", () => {
    expect(TARGETS.map((target) => nodeArchiveName("22.20.0", target))).toEqual([
      "node-v22.20.0-linux-x64.tar.gz",
      "node-v22.20.0-linux-arm64.tar.gz",
      "node-v22.20.0-darwin-x64.tar.gz",
      "node-v22.20.0-darwin-arm64.tar.gz",
      "node-v22.20.0-win-x64.zip",
      "node-v22.20.0-win-arm64.zip",
    ]);
    expect(TARGETS.map((target) => assetFileName(target))).toEqual([
      "rad-agent-linux-x64.tar.gz",
      "rad-agent-linux-arm64.tar.gz",
      "rad-agent-darwin-x64.tar.gz",
      "rad-agent-darwin-arm64.tar.gz",
      "rad-agent-windows-x64.zip",
      "rad-agent-windows-arm64.zip",
    ]);
  });
});

describe("launchers", () => {
  it("windows launcher uses CRLF and forwards arguments", () => {
    const text = windowsLauncher();
    expect(text).toContain("\r\n");
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text).toContain("%*");
    expect(text).toContain("%~dp0..\\node\\node.exe");
    expect(text).toContain("%~dp0..\\app\\dist\\cli.js");
  });

  it("unix launchers start with a shebang and exec the bundled node without depending on PATH", () => {
    for (const text of [unixLauncher(), unixNpmWrapper()]) {
      expect(text.startsWith("#!/bin/sh\n")).toBe(true);
      expect(text).not.toContain("\r");
      expect(text).toMatch(/^exec "\$here\/node\/bin\/node" .* "\$@"$/m);
    }
    expect(unixLauncher()).toContain("app/dist/cli.js");
    expect(unixNpmWrapper()).toContain("node/lib/node_modules/npm/bin/npm-cli.js");
  });
});

describe("findPlatformSpecificPackages", () => {
  it("flags production packages with os or cpu fields and ignores dev-only ones", () => {
    const lock = {
      packages: {
        "": { name: "x" },
        "node_modules/a": {},
        "node_modules/b": { os: ["linux"] },
        "node_modules/c": { cpu: ["x64"], dev: true },
        "node_modules/d": { cpu: ["arm64"], optional: true },
      },
    };
    expect(findPlatformSpecificPackages(lock)).toEqual(["node_modules/b", "node_modules/d"]);
  });
});

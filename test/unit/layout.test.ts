import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TARGETS,
  assetFileName,
  buildLayout,
  currentTarget,
  findInstallRoot,
  findRunningBuild,
  installLayout,
} from "../../src/layout.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "layout-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const info = { name: "Rad Agent", command: "rad-agent", version: "1.0.0", pi: "1.8.0", node: "22", target: "linux-x64", commit: "abc" };

function makeBuild(root: string): string {
  mkdirSync(join(root, "app", "dist"), { recursive: true });
  writeFileSync(join(root, "build.json"), JSON.stringify(info));
  return pathToFileURL(join(root, "app", "dist", "layout.js")).href;
}

describe("layout", () => {
  it("maps asset names for all six targets", () => {
    expect(TARGETS).toHaveLength(6);
    expect(assetFileName("windows-x64")).toBe("rad-agent-windows-x64.zip");
    expect(assetFileName("windows-arm64")).toBe("rad-agent-windows-arm64.zip");
    for (const t of ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"] as const) {
      expect(assetFileName(t)).toBe(`rad-agent-${t}.tar.gz`);
    }
  });

  it("maps platform and arch to a target", () => {
    expect(currentTarget("win32", "x64")).toBe("windows-x64");
    expect(currentTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(currentTarget("linux", "arm64")).toBe("linux-arm64");
    expect(currentTarget("linux", "ia32")).toBeUndefined();
    expect(currentTarget("freebsd", "x64")).toBeUndefined();
  });

  it("finds the running build two levels above dist", () => {
    const root = join(tmp, "build");
    const build = findRunningBuild(makeBuild(root));
    expect(build?.root).toBe(root);
    expect(build?.info.version).toBe("1.0.0");
  });

  it("returns undefined outside a build", () => {
    mkdirSync(join(tmp, "app", "dist"), { recursive: true });
    expect(findRunningBuild(pathToFileURL(join(tmp, "app", "dist", "x.js")).href)).toBeUndefined();
  });

  it("finds the install root only when versions/<v> and current exist", () => {
    const installRoot = join(tmp, "install");
    const root = join(installRoot, "versions", "1.0.0");
    const build = findRunningBuild(makeBuild(root))!;
    expect(findInstallRoot(build)).toBeUndefined();
    writeFileSync(installLayout.currentFile(installRoot), "1.0.0\n");
    expect(findInstallRoot(build)).toBe(installRoot);
  });

  it("is not installed when the build is not under versions/", () => {
    const root = join(tmp, "elsewhere", "1.0.0");
    const build = findRunningBuild(makeBuild(root))!;
    writeFileSync(join(tmp, "current"), "x");
    expect(findInstallRoot(build)).toBeUndefined();
  });

  it("builds platform-specific paths", () => {
    expect(buildLayout.launcher("/r", "linux")).toBe("/r/bin/rad-agent");
    expect(buildLayout.launcher("C:\\r", "win32")).toBe("C:\\r\\bin\\rad-agent.cmd");
    expect(buildLayout.npm("/r", "darwin")).toBe("/r/bin/npm");
    expect(buildLayout.npm("C:\\r", "win32")).toBe("C:\\r\\node\\npm.cmd");
    expect(buildLayout.nodeBinDir("/r", "linux")).toBe("/r/node/bin");
    expect(buildLayout.nodeBinDir("C:\\r", "win32")).toBe("C:\\r\\node");
    expect(buildLayout.toolsDir("/r", "linux")).toBe("/r/tools");
    expect(buildLayout.toolsDir("C:\\r", "win32")).toBe("C:\\r\\tools");
  });
});

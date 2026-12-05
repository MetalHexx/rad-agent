import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildLayout, currentTarget, installLayout, assetFileName, type TargetId } from "../../../src/layout.js";
import { InvalidBuildError, LockHeldError, NoBuildForTargetError, applyUpdate } from "../../../src/update/apply.js";
import { ChecksumMismatchError } from "../../../src/update/download.js";
import { ReleaseNotFoundError } from "../../../src/update/release-source.js";
import { startReleaseServer, type ReleaseServer } from "../../support/release-server.js";

const target: TargetId = currentTarget() ?? "linux-x64";
const asset = assetFileName(target);

type NodeKind = "starts" | "fails" | "present" | "none";

/**
 * A stand-in for the build's bundled Node: "starts" runs and exits 0, "fails" exits non-zero, "present" only has to
 * exist (an installed build that is never launched), "none" leaves it out. Windows can only start a real
 * executable, so there "starts" is a copy of the running Node and the other kinds are plain files.
 */
function writeNode(root: string, kind: NodeKind): void {
  if (kind === "none") return;
  const dir = buildLayout.nodeBinDir(root, process.platform);
  mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") {
    const file = join(dir, "node.exe");
    if (kind === "starts") copyFileSync(process.execPath, file);
    else writeFileSync(file, "not an executable");
  } else {
    const file = join(dir, "node");
    writeFileSync(file, `#!/bin/sh\nexit ${kind === "fails" ? 1 : 0}\n`);
    chmodSync(file, 0o755);
  }
}

function writeBuild(root: string, version: string, shape: { node?: NodeKind; launcher?: boolean } = {}): void {
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "build.json"), JSON.stringify({ name: "Rad Agent", command: "rad-agent", version, pi: "1.8.0", node: "26.0.0", target, commit: "abc" }));
  if (shape.launcher !== false) writeFileSync(buildLayout.launcher(root, process.platform), "launcher");
  writeNode(root, shape.node ?? "present");
  writeFileSync(join(root, "marker.txt"), `built for ${version}`);
}

function pack(buildDir: string, archive: string): void {
  const windows = process.platform === "win32";
  const tar = windows ? join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const args = windows ? ["-a", "-cf", archive, "-C", buildDir, "."] : ["-czf", archive, "-C", buildDir, "."];
  const packed = spawnSync(tar, args, { encoding: "utf8" });
  if (packed.status !== 0) throw new Error(`could not pack: ${packed.stderr}`);
}

interface ArchiveShape {
  node?: NodeKind;
  launcher?: boolean;
  notAnArchive?: boolean;
}

/** A release folder with a manifest; its archive holds a runnable build unless `shape` says otherwise, and is skipped without `assets`. */
function makeRelease(base: string, version: string, pi = "1.8.0", assets = true, shape: ArchiveShape = {}): { version: string; dir: string } {
  const build = join(base, `build-${version}`);
  const dir = join(base, `release-${version}`);
  mkdirSync(dir, { recursive: true });
  if (assets) {
    if (shape.notAnArchive) {
      writeFileSync(join(dir, asset), "this is not an archive");
    } else {
      writeBuild(build, version, { node: shape.node ?? "starts", launcher: shape.launcher });
      pack(build, join(dir, asset));
    }
  }
  const sha256 = assets ? createHash("sha256").update(readFileSync(join(dir, asset))).digest("hex") : "";
  const manifest = { version, name: "Rad Agent", pi, node: "26.0.0", commit: "abc", assets: assets ? { [target]: { file: asset, sha256 } } : {} };
  writeFileSync(join(dir, "release.json"), JSON.stringify(manifest));
  return { version, dir };
}

/** Relative path and content of every file under `dir`, so two states can be compared. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(`${relative(dir, full)}=${readFileSync(full, "utf8")}`);
    }
  };
  walk(dir);
  return out.sort();
}

const BAD_ARCHIVES: Array<[string, string, ArchiveShape, RegExp]> = [
  ["is not an archive at all", "0.4.0", { notAnArchive: true }, /could not unpack/],
  ["has no launcher", "0.5.0", { launcher: false }, /does not contain a valid 0\.5\.0 build/],
  ["has no bundled Node", "0.6.0", { node: "none" }, /does not contain a valid 0\.6\.0 build/],
  ["has a bundled Node that cannot start", "0.7.0", { node: "fails" }, /bundled Node could not start/],
];

describe("applyUpdate", { timeout: 120_000 }, () => {
  let base: string;
  let server: ReleaseServer;
  let root: string;
  let log: string[];

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "rad-agent-apply-"));
  });
  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const releases = new Map<string, { version: string; dir: string }>();
  const release = (version: string): { version: string; dir: string } => {
    if (!releases.has(version)) releases.set(version, makeRelease(base, version, version === "0.2.0" ? "1.9.0" : "1.8.0"));
    return releases.get(version)!;
  };

  async function serve(versions: string[], latest: string): Promise<void> {
    server = await startReleaseServer({ releases: versions.map(release), latest });
  }

  function install(versions: string[], current: string): void {
    root = mkdtempSync(join(tmpdir(), "rad-agent-install-"));
    for (const version of versions) writeBuild(join(root, "versions", version), version);
    writeFileSync(installLayout.currentFile(root), `${current}\n`);
  }

  const apply = (currentVersion: string, extra: { requested?: string; force?: boolean } = {}) =>
    applyUpdate({ installRoot: root, target, currentVersion, force: false, baseUrl: server.baseUrl, log: (line) => log.push(line), ...extra });

  const current = (): string => readFileSync(installLayout.currentFile(root), "utf8");
  const versions = (): string[] => readdirSync(join(root, "versions")).sort();
  const archiveRequests = (): string[] => server.requests.filter((path) => path.endsWith(asset));

  beforeEach(() => {
    log = [];
  });
  afterEach(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("downloads the latest release, switches to it atomically and keeps the previous version", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");

    const result = await apply("0.1.0");

    expect(result).toEqual({ from: "0.1.0", to: "0.2.0", changed: true, piTo: "1.9.0" });
    expect(current()).toBe("0.2.0\n");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
    expect(readFileSync(join(root, "versions", "0.2.0", "marker.txt"), "utf8")).toBe("built for 0.2.0");
    expect(readdirSync(root).sort()).toEqual(["current", "versions"]);
  });

  it("does nothing when already on the latest version", async () => {
    install(["0.2.0"], "0.2.0");
    await serve(["0.2.0"], "0.2.0");
    const before = tree(root);

    const result = await apply("0.2.0");

    expect(result).toMatchObject({ changed: false, to: "0.2.0" });
    expect(archiveRequests()).toEqual([]);
    expect(tree(root)).toEqual(before);
    expect(log.join("\n")).toContain("Already on 0.2.0");
  });

  it("reinstalls the running version with force, replacing its folder and keeping the rollback version", async () => {
    install(["0.1.0", "0.2.0"], "0.2.0");
    writeFileSync(join(root, "versions", "0.2.0", "marker.txt"), "tampered");
    await serve(["0.1.0", "0.2.0"], "0.2.0");

    const result = await apply("0.2.0", { force: true });

    expect(result.changed).toBe(true);
    expect(archiveRequests()).toHaveLength(1);
    expect(readFileSync(join(root, "versions", "0.2.0", "marker.txt"), "utf8")).toBe("built for 0.2.0");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
    expect(current()).toBe("0.2.0\n");
  });

  it("rolls back to the kept previous version without downloading anything", async () => {
    install(["0.1.0", "0.2.0"], "0.2.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");

    const result = await apply("0.2.0", { requested: "0.1.0" });

    expect(result).toMatchObject({ from: "0.2.0", to: "0.1.0", changed: true });
    expect(archiveRequests()).toEqual([]);
    expect(current()).toBe("0.1.0\n");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
    expect(log.join("\n")).toContain("Rolling back");
  });

  it("re-extracts an existing version folder that is damaged", async () => {
    install(["0.1.0", "0.2.0"], "0.2.0");
    rmSync(buildLayout.launcher(join(root, "versions", "0.1.0"), process.platform));
    await serve(["0.1.0", "0.2.0"], "0.2.0");

    await apply("0.2.0", { requested: "0.1.0" });

    expect(archiveRequests()).toHaveLength(1);
    expect(existsSync(buildLayout.launcher(join(root, "versions", "0.1.0"), process.platform))).toBe(true);
    expect(current()).toBe("0.1.0\n");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
  });

  it("changes nothing when the download does not match its checksum", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");
    server.setFault(asset, "corrupt");
    const before = tree(root);

    await expect(apply("0.1.0")).rejects.toBeInstanceOf(ChecksumMismatchError);

    expect(tree(root)).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(["current", "versions"]);
    expect(versions()).toEqual(["0.1.0"]);
  });

  it("changes nothing when the download is cut off", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");
    server.setFault(asset, "drop-midway");
    const before = tree(root);

    await expect(apply("0.1.0")).rejects.toThrow();

    expect(tree(root)).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(["current", "versions"]);
  });

  it.each(BAD_ARCHIVES)("changes nothing when a download with a matching checksum %s", async (_name, version, shape, message) => {
    install(["0.1.0"], "0.1.0");
    server = await startReleaseServer({ releases: [makeRelease(base, version, "1.8.0", true, shape)], latest: version });
    const before = tree(root);

    const failure = apply("0.1.0");
    await expect(failure).rejects.toBeInstanceOf(InvalidBuildError);
    await expect(failure).rejects.toThrow(message);

    expect(current()).toBe("0.1.0\n");
    expect(tree(root)).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(["current", "versions"]);
    expect(versions()).toEqual(["0.1.0"]);
  });

  it("refuses to run while another update holds the lock, and leaves that lock alone", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");
    const lock = installLayout.lockFile(root);
    writeFileSync(lock, "999\n");

    await expect(apply("0.1.0")).rejects.toBeInstanceOf(LockHeldError);

    expect(existsSync(lock)).toBe(true);
    expect(current()).toBe("0.1.0\n");
    expect(server.requests).toEqual([]);
  });

  it("takes over a lock left by a crashed update and removes it when done", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");
    const lock = installLayout.lockFile(root);
    writeFileSync(lock, "999\n");
    const old = new Date(Date.now() - 20 * 60 * 1000);
    utimesSync(lock, old, old);

    await apply("0.1.0");

    expect(current()).toBe("0.2.0\n");
    expect(existsSync(lock)).toBe(false);
  });

  it("releases the lock when the update fails", async () => {
    install(["0.1.0"], "0.1.0");
    await serve(["0.1.0"], "0.1.0");

    await expect(apply("0.1.0", { requested: "9.9.9" })).rejects.toBeInstanceOf(ReleaseNotFoundError);

    expect(existsSync(installLayout.lockFile(root))).toBe(false);
  });

  it("fails plainly when the release has no build for this platform", async () => {
    const bare = makeRelease(base, "0.3.0", "1.8.0", false);
    install(["0.1.0"], "0.1.0");
    server = await startReleaseServer({ releases: [bare], latest: "0.3.0" });

    await expect(apply("0.1.0")).rejects.toBeInstanceOf(NoBuildForTargetError);
    expect(current()).toBe("0.1.0\n");
  });

  it("prunes versions other than the new and previous ones without leaving a partly deleted real folder", async () => {
    install(["0.0.1", "0.1.0"], "0.1.0");
    await serve(["0.1.0", "0.2.0"], "0.2.0");
    const oldDir = join(root, "versions", "0.0.1");
    writeFileSync(join(oldDir, "nested.txt"), "x");
    if (process.platform !== "win32") chmodSync(oldDir, 0o555);

    try {
      await apply("0.1.0");

      const real = versions().filter((name) => !name.startsWith("."));
      expect(real).toEqual(["0.1.0", "0.2.0"]);
      for (const name of real) {
        expect(statSync(buildLayout.launcher(join(root, "versions", name), process.platform)).isFile(), name).toBe(true);
      }
    } finally {
      if (process.platform !== "win32") for (const name of readdirSync(join(root, "versions"))) {
        if (name.includes("0.0.1")) chmodSync(join(root, "versions", name), 0o755);
      }
    }
  });

  it("sweeps the scratch folders an installer left behind", async () => {
    install(["0.1.0"], "0.1.0");
    const leftovers = [".0.1.0.old.4242", ".0.2.0.partial.4242"];
    for (const name of leftovers) mkdirSync(join(root, "versions", name, "node"), { recursive: true });
    await serve(["0.1.0", "0.2.0"], "0.2.0");

    await apply("0.1.0");

    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
  });

  it("keeps every version when the pointer does not move", async () => {
    install(["0.0.1", "0.1.0", "0.2.0"], "0.2.0");
    await serve(["0.2.0"], "0.2.0");

    await apply("0.2.0", { force: true });

    expect(versions()).toEqual(["0.0.1", "0.1.0", "0.2.0"]);
  });
});

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildLayout, currentTarget, type TargetId } from "../../src/layout.js";
import { ENV_NO_UPDATE_CHECK, envName } from "../../src/product.js";
import { REPO_ROOT, mergeEnv, runCommand, type RunResult } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

export const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];

/** Environment variables the installers read; the sandbox clears them so a developer's own settings cannot leak in. */
const KEPT_PRODUCT_ENV = new Set([envName("HOME"), ENV_NO_UPDATE_CHECK]);

export interface ReleaseManifest {
  version: string;
  assets: Partial<Record<TargetId, { file: string; sha256: string }>>;
}

/** The packager output under test (`RAD_AGENT_RELEASE_DIR`), or undefined when the suite should skip. */
export function releaseDirFromEnv(): string | undefined {
  return process.env.RAD_AGENT_RELEASE_DIR || undefined;
}

export async function readManifest(releaseDir: string): Promise<ReleaseManifest> {
  return JSON.parse(await readFile(join(releaseDir, "release.json"), "utf8")) as ReleaseManifest;
}

/** The release's archive file for the machine running the tests. */
export function assetForHost(manifest: ReleaseManifest): string {
  const target = currentTarget();
  const asset = target ? manifest.assets[target] : undefined;
  if (!asset) throw new Error(`the release has no asset for this machine (${target ?? process.platform}); package it first`);
  return asset.file;
}

/** Symlinks `target` at `link`, copying instead where the account may not create symlinks. */
async function linkOrCopy(target: string, link: string): Promise<void> {
  try {
    await symlink(target, link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    await copyFile(target, link);
  }
}

/**
 * Copies the small release files and the installers (always the checked-in ones) into a fresh folder and links
 * the large archives, so the server can serve a complete release without copying hundreds of megabytes.
 */
export async function stageRelease(releaseDir: string): Promise<{ dir: string; dispose(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "rad-agent-release-"));
  for (const name of await readdir(releaseDir)) {
    if (name === "install.sh" || name === "install.ps1") continue;
    if (name === "SHA256SUMS" || name === "release.json") await copyFile(join(releaseDir, name), join(dir, name));
    else await linkOrCopy(resolve(releaseDir, name), join(dir, name));
  }
  for (const installer of ["install.sh", "install.ps1"]) {
    await copyFile(join(REPO_ROOT, installer), join(dir, installer)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  return { dir, dispose: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

/** Replaces the digest on `file`'s line of `SHA256SUMS` text with a wrong one, leaving every other line intact. */
export function withWrongDigest(sums: string, file: string): string {
  let changed = false;
  const lines = sums.split("\n").map((line) => {
    const [digest, name] = line.trim().split(/\s+/);
    if (name?.replace(/^\*/, "") !== file || !digest) return line;
    changed = true;
    return `${digest[0] === "0" ? "1" : "0"}${line.trim().slice(1)}`;
  });
  if (!changed) throw new Error(`SHA256SUMS has no line for ${file}`);
  return lines.join("\n");
}

export interface FakeRelease {
  version: string;
  dir: string;
}

/**
 * Builds stand-in releases (one folder per version, each holding the host's archive, `SHA256SUMS`, `release.json`
 * and the checked-in installers) for layout tests that need several versions. The stand-in build has only the
 * files an installer checks, not the real app. `nodeStarts: false` makes its Node fail, as a host missing a
 * shared library would.
 */
export async function createFakeReleases(
  versions: string[],
  hostArchive: string,
  options: { nodeStarts?: boolean } = {},
): Promise<{ releases: FakeRelease[]; dispose(): Promise<void> }> {
  const base = await mkdtemp(join(tmpdir(), "rad-agent-fake-release-"));
  const windows = process.platform === "win32";
  const releases: FakeRelease[] = [];
  for (const version of versions) {
    const build = join(base, `build-${version}`);
    const dir = join(base, `release-${version}`);
    await mkdir(join(build, "bin"), { recursive: true });
    await mkdir(dir, { recursive: true });
    await writeFile(join(build, "build.json"), `${JSON.stringify({ version }, null, 2)}\n`);
    if (windows) {
      await mkdir(join(build, "node"), { recursive: true });
      await writeFile(buildLayout.launcher(build, "win32"), "@echo off\r\n");
      if (options.nodeStarts === false) await writeFile(join(build, "node", "node.exe"), "not an executable");
      else await copyFile(process.execPath, join(build, "node", "node.exe"));
    } else {
      await mkdir(join(build, "node", "bin"), { recursive: true });
      await writeFile(buildLayout.launcher(build, "linux"), "#!/bin/sh\nexit 0\n");
      await writeFile(join(build, "node", "bin", "node"), options.nodeStarts === false ? "#!/bin/sh\nexit 127\n" : "#!/bin/sh\necho v0.0.0\n");
      await chmod(buildLayout.launcher(build, "linux"), 0o755);
      await chmod(join(build, "node", "bin", "node"), 0o755);
    }
    const archive = join(dir, hostArchive);
    const tar = windows ? join(process.env.SystemRoot ?? "C:\Windows", "System32", "tar.exe") : "tar";
    const args = windows ? ["-a", "-cf", archive, "-C", build, "."] : ["-czf", archive, "-C", build, "."];
    const packed = spawnSync(tar, args, { encoding: "utf8" });
    if (packed.status !== 0) throw new Error(`could not pack the stand-in build: ${packed.stderr || packed.error?.message}`);
    const sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");
    await writeFile(join(dir, "SHA256SUMS"), `${sha256}  ${hostArchive}\n`);
    await writeFile(join(dir, "release.json"), `${JSON.stringify({ version }, null, 2)}\n`);
    for (const installer of ["install.sh", "install.ps1"]) await copyFile(join(REPO_ROOT, installer), join(dir, installer));
    releases.push({ version, dir });
  }
  return { releases, dispose: () => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

export interface InstallSandbox extends Sandbox {
  /** Where the installer puts versions and `current`. */
  installDir: string;
  /** Where the installer puts the launcher shim. */
  binDir: string;
  stub: StubModel;
  /** The environment for an installer run: install and bin folders inside the sandbox, releases from `baseUrl`. */
  installEnv(baseUrl: string, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  disposeAll(): Promise<void>;
}

/** A sandbox with the install and bin folders inside it, and the stub model registered in its `~/.rad`. */
export async function createInstallSandbox(): Promise<InstallSandbox> {
  const sandbox = await createSandbox();
  const stub = await startStubModel();
  await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);

  const installDir = join(sandbox.root, "install");
  const binDir = join(sandbox.root, "bin");
  const env = sandbox.env;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith("RAD_AGENT_") && !KEPT_PRODUCT_ENV.has(key.toUpperCase())) delete env[key];
  }
  if (process.platform !== "win32") env.SHELL = "/bin/bash";

  return {
    ...sandbox,
    installDir,
    binDir,
    stub,
    installEnv: (baseUrl, extra) =>
      mergeEnv(env, {
        RAD_AGENT_INSTALL_DIR: installDir,
        RAD_AGENT_BIN_DIR: binDir,
        RAD_AGENT_RELEASE_BASE_URL: baseUrl,
        ...extra,
      }),
    async disposeAll() {
      await stub.close();
      await sandbox.dispose();
    },
  };
}

/** Runs the launcher shim (`<bin>/rad-agent`, or `.cmd` on Windows) with `args`, as a user's shell would. */
export function launchShim(shim: string, args: string[], sandbox: Sandbox, extraEnv?: NodeJS.ProcessEnv): Promise<RunResult> {
  return runCommand([shim], args, mergeEnv(sandbox.env, extraEnv), sandbox.cwd);
}

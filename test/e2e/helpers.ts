import { copyFile, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { currentTarget, type TargetId } from "../../src/layout.js";
import { REPO_ROOT, mergeEnv, runCommand, type RunResult } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

export const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];

/** Environment variables the installers read; the sandbox clears them so a developer's own settings cannot leak in. */
const KEPT_PRODUCT_ENV = new Set(["RAD_AGENT_HOME", "RAD_AGENT_NO_UPDATE_CHECK"]);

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

/**
 * Copies the small release files and the installers (always the checked-in ones) into a fresh folder and links
 * the large archives, so the server can serve a complete release without copying hundreds of megabytes.
 */
export async function stageRelease(releaseDir: string): Promise<{ dir: string; dispose(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "rad-agent-release-"));
  for (const name of await readdir(releaseDir)) {
    if (name === "install.sh" || name === "install.ps1") continue;
    if (name === "SHA256SUMS" || name === "release.json") await copyFile(join(releaseDir, name), join(dir, name));
    else await symlink(resolve(releaseDir, name), join(dir, name));
  }
  for (const installer of ["install.sh", "install.ps1"]) {
    await copyFile(join(REPO_ROOT, installer), join(dir, installer)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  return { dir, dispose: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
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

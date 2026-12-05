import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { buildLayout, installLayout, type BuildInfo, type TargetId } from "../layout.js";
import { downloadVerified } from "./download.js";
import { SAFE_VERSION, assetUrl, fetchManifest, type FetchImpl } from "./release-source.js";
import { isNewerVersion } from "./version.js";

export interface ApplyOptions {
  installRoot: string;
  target: TargetId;
  currentVersion: string;
  requested?: string;
  force: boolean;
  baseUrl: string;
  log: (line: string) => void;
  signal?: AbortSignal;
  /** Used for the manifest and the archive; defaults to `globalThis.fetch`. */
  fetchImpl?: FetchImpl;
}

export interface ApplyResult {
  from: string;
  to: string;
  changed: boolean;
  piTo: string;
}

/** Another update holds the install lock. */
export class LockHeldError extends Error {
  constructor(readonly lockFile: string) {
    super(`another update is running (${lockFile})`);
    this.name = "LockHeldError";
  }
}

/** The release has no archive for this machine's target. */
export class NoBuildForTargetError extends Error {
  constructor(version: string, target: TargetId) {
    super(`version ${version} has no build for ${target}`);
    this.name = "NoBuildForTargetError";
  }
}

/** The downloaded archive could not be unpacked or does not hold the build it promised. */
export class InvalidBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBuildError";
  }
}

const STALE_LOCK_MS = 15 * 60 * 1000;
const MANIFEST_TIMEOUT_MS = 15_000;
const NODE_START_TIMEOUT_MS = 30_000;

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Exclusive-creates the lock file; a lock older than 15 minutes is a crashed update's and is taken over. */
async function acquireLock(lockFile: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lockFile, "wx");
      await handle.writeFile(`${process.pid}\n`).catch(() => {});
      await handle.close();
      return () => rm(lockFile, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lockFile).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs < STALE_LOCK_MS) break;
      await rm(lockFile, { force: true });
    }
  }
  throw new LockHeldError(lockFile);
}

const bundledNode = (dir: string): string =>
  join(buildLayout.nodeBinDir(dir, process.platform), process.platform === "win32" ? "node.exe" : "node");

/** True when `dir` holds a build of `version` for `target` with its launcher and bundled Node. */
function isValidBuild(dir: string, version: string, target: TargetId): boolean {
  try {
    const info = JSON.parse(readFileSync(join(dir, "build.json"), "utf8")) as Partial<BuildInfo>;
    return (
      info.version === version &&
      info.target === target &&
      exists(buildLayout.launcher(dir, process.platform)) &&
      exists(bundledNode(dir))
    );
  } catch {
    return false;
  }
}

/** True when the build's own Node starts and answers `--version`, the same check both installers make before they switch. */
function bundledNodeStarts(dir: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(bundledNode(dir), ["--version"], { timeout: NODE_START_TIMEOUT_MS, windowsHide: true }, (error) => resolve(error === null));
    } catch {
      // Windows throws from spawn itself for a file it cannot execute (not a valid executable).
      resolve(false);
    }
  });
}

/** The installers' "bundled Node could not start" message, with the platform's usual cause. */
function nodeStartFailure(): InvalidBuildError {
  const hint =
    process.platform === "linux"
      ? " On Linux this is usually a missing libatomic: install it (apt: libatomic1, dnf: libatomic) and run this again"
      : process.platform === "win32"
        ? " Antivirus software may have blocked it; allow it and run this again"
        : "";
  return new InvalidBuildError(`The bundled Node could not start on this machine.${hint}`);
}

/** Unpacks with the system tar: `tar -xzf` on unix, and on Windows its own `tar.exe` (bsdtar reads zip), never one from PATH. */
function extractArchive(archive: string, destDir: string): Promise<void> {
  const windows = process.platform === "win32";
  const tar = windows ? join(process.env["SystemRoot"] ?? process.env["windir"] ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const args = windows ? ["-xf", archive, "-C", destDir] : ["-xzf", archive, "-C", destDir];
  return new Promise((resolve, reject) => {
    const child = spawn(tar, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => reject(new InvalidBuildError(`could not run ${tar}: ${error.message}`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new InvalidBuildError(`could not unpack ${basename(archive)}: ${stderr.trim() || `exit ${code}`}`)),
    );
  });
}

/** Moves `dir` aside and removes it best-effort, so a half-deleted folder never sits under a real version name. */
async function retire(dir: string, aside: string): Promise<void> {
  try {
    await rename(dir, aside);
  } catch {
    return;
  }
  await rm(aside, { recursive: true, force: true }).catch(() => {});
}

function formatSize(bytes: number | undefined): string {
  return bytes === undefined ? "" : ` (${(bytes / (1024 * 1024)).toFixed(1)} MB)`;
}

/**
 * Switches the install to `requested` (or the latest release), atomically: the new build is downloaded,
 * verified and unpacked beside the old ones, and one rename of the `current` pointer makes it active.
 * Any failure before that rename leaves the install exactly as it was.
 */
export async function applyUpdate(o: ApplyOptions): Promise<ApplyResult> {
  const { installRoot, target, currentVersion, force, baseUrl, log, signal } = o;
  const requested = o.requested?.replace(/^v/, "");
  if (requested !== undefined && !SAFE_VERSION.test(requested)) throw new Error(`not a valid version: ${o.requested}`);

  const versionsDir = installLayout.versionsDir(installRoot);
  const tmpRoot = installLayout.tmpDir(installRoot);
  const rand = randomBytes(4).toString("hex");
  const workDir = join(tmpRoot, rand);
  let partial: string | undefined;

  const releaseLock = await acquireLock(installLayout.lockFile(installRoot));
  try {
    let stepNumber = 0;
    const step = (text: string): void => log(`${++stepNumber}. ${text}`);

    step(requested ? `Checking release ${requested}` : "Checking for the latest release");
    const manifest = await fetchManifest(baseUrl, requested, { timeoutMs: MANIFEST_TIMEOUT_MS, signal, fetchImpl: o.fetchImpl });
    const version = manifest.version;
    if (requested !== undefined && version !== requested) {
      throw new InvalidBuildError(`the release for ${requested} describes version ${version}`);
    }
    if (version === currentVersion && !force) {
      log(`Already on ${version}`);
      return { from: currentVersion, to: version, changed: false, piTo: manifest.pi };
    }
    if (isNewerVersion(currentVersion, version)) log(`Rolling back from ${currentVersion} to ${version}`);

    const asset = manifest.assets[target];
    if (!asset) throw new NoBuildForTargetError(version, target);

    await mkdir(versionsDir, { recursive: true });
    const versionDir = installLayout.versionDir(installRoot, version);
    const present = exists(versionDir);
    let reuse = false;
    if (present && !force) {
      reuse = isValidBuild(versionDir, version, target);
      if (!reuse) log(`The installed ${version} is damaged; replacing it.`);
    }

    if (reuse) {
      step(`${version} is already installed; reusing it`);
    } else {
      await mkdir(workDir, { recursive: true });
      const archive = join(workDir, asset.file);
      await downloadVerified({
        url: assetUrl(baseUrl, version, asset.file),
        destFile: archive,
        sha256: asset.sha256,
        fetchImpl: o.fetchImpl ?? fetch,
        signal,
        onStart: (bytes) => step(`Downloading ${asset.file}${formatSize(bytes)}`),
      });
      step("Checksum verified");

      step(`Installing ${version}`);
      partial = join(versionsDir, `.${version}.partial.${rand}`);
      await mkdir(partial, { recursive: true });
      await extractArchive(archive, partial);
      if (!isValidBuild(partial, version, target)) {
        throw new InvalidBuildError(`${asset.file} does not contain a valid ${version} build for ${target}`);
      }
      if (!(await bundledNodeStarts(partial))) throw nodeStartFailure();

      const aside = join(versionsDir, `.${version}.old.${rand}`);
      if (present) await rename(versionDir, aside);
      try {
        await rename(partial, versionDir);
      } catch (error) {
        if (present) await rename(aside, versionDir).catch(() => {});
        throw error;
      }
      partial = undefined;
    }

    step(`Switching to ${version}`);
    const currentFile = installLayout.currentFile(installRoot);
    let previous = "";
    try {
      previous = readFileSync(currentFile, "utf8").trim();
    } catch {}
    const currentTmp = join(installRoot, `current.tmp-${rand}`);
    try {
      writeFileSync(currentTmp, `${version}\n`);
      renameSync(currentTmp, currentFile);
    } catch (error) {
      await rm(currentTmp, { force: true });
      throw error;
    }

    if (previous && previous !== version) {
      const keep = new Set([version, previous, currentVersion]);
      for (const entry of await readdir(versionsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || keep.has(entry.name)) continue;
        await retire(join(versionsDir, entry.name), join(versionsDir, `.${entry.name}.old.${rand}`));
      }
    }

    return { from: currentVersion, to: version, changed: true, piTo: manifest.pi };
  } finally {
    if (partial) await rm(partial, { recursive: true, force: true }).catch(() => {});
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    await removeLeftovers(versionsDir);
    await releaseLock().catch(() => {});
  }
}

/** Removes the `.<v>.old.<id>` and `.<v>.partial.<id>` folders either this command or an installer left; each removal is best-effort. */
async function removeLeftovers(versionsDir: string): Promise<void> {
  const entries = await readdir(versionsDir).catch(() => [] as string[]);
  for (const name of entries) {
    if (/^\..*\.(old|partial)\./.test(name)) {
      await rm(join(versionsDir, name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

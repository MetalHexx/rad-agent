import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { readBindings, type BindingsFile } from "./bindings.js";
import { remoteIdentity } from "./identity.js";
import { findGitLocation, type GitLocation } from "./location.js";
import { REMOTE } from "./model.js";
import { neutralCwd, promptlessGitEnv, runCommand, type RunCommand } from "../github/run.js";
import { safeDisplayPath, sanitizeRegistryText } from "./text.js";
import type { RegistryIndex } from "./tree.js";

const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const SIGN_IN = /Permission denied|Host key verification failed/i;

export type VerifyResult = { ok: true; root: string } | { ok: false; problem: string; mainCheckout?: string };

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Whether a folder is a working checkout of the GitHub repo `github`, from files alone. Problems are fixed words
 * that echo nothing read from the folder. A worktree is refused with `mainCheckout` so the caller can offer it.
 */
export function verifyFolder(github: string, path: string): VerifyResult {
  const folder = resolve(path);
  if (!isDirectory(folder)) return { ok: false, problem: "that folder doesn't exist" };
  const location = findGitLocation(folder);
  if (!location) return { ok: false, problem: "that folder isn't a git repo" };
  const wanted = github.toLowerCase();
  if (!location.remotes.some((remote) => remoteIdentity(remote.url) === wanted)) {
    return { ok: false, problem: "that folder holds a different repo" };
  }
  if (location.worktree) {
    return { ok: false, problem: "that folder is a worktree", ...(location.mainCheckout ? { mainCheckout: location.mainCheckout } : {}) };
  }
  return { ok: true, root: location.root };
}

/** `verifyFolder` for a repo that is in the registry, by name. */
export function verifyBindingPath(index: RegistryIndex, repo: string, path: string): VerifyResult {
  const entry = index.repo(repo);
  if (!entry) return { ok: false, problem: "that repo isn't in the registry" };
  return verifyFolder(entry.github, path);
}

/** Why an add records no folder: a worktree whose main checkout isn't known, a path that can't be shown, a folder that isn't the repo, or a bindings file that can't be read. */
export type NoFolderWhy = "worktree" | "unsafe" | "unverified" | "bindings";

/**
 * The folder an add records as where the repo lives, or why none is. `worktree`: the person stands in one, and `path`
 * is its main checkout. `replaces`: the folder already recorded under the same name, which the new one takes the place of.
 */
export type FolderPlan = { kind: "record"; path: string; worktree: boolean; replaces?: string } | { kind: "none"; why: NoFolderWhy };

/**
 * The folder to record for a repo just added from `folder`: its root, or for a worktree its main checkout (worktrees
 * are never bound). Nothing is recorded unless the folder is a checkout of `github` whose path can be shown whole. With
 * `bindings` (the name the entry will have and the bindings file), nothing is recorded either when that file can't be
 * read, and a folder already recorded under that name is named as the one it replaces.
 */
export function planFolderBinding(github: string, folder: string, bindings?: { name: string; file: string }): FolderPlan {
  const location = findGitLocation(folder);
  if (!location) return { kind: "none", why: "unverified" };
  const path = location.worktree ? location.mainCheckout : location.root;
  if (path === undefined) return { kind: "none", why: "worktree" };
  const verified = verifyFolder(github, path);
  if (!verified.ok) return { kind: "none", why: "unverified" };
  if (safeDisplayPath(verified.root) === undefined) return { kind: "none", why: "unsafe" };
  if (bindings === undefined) return { kind: "record", path: verified.root, worktree: location.worktree };
  const read = readBindings(bindings.file);
  if (!read.ok) return { kind: "none", why: "bindings" };
  const lower = bindings.name.toLowerCase();
  const old = Object.entries(read.file.bindings).find(([name]) => name.toLowerCase() === lower)?.[1].path;
  const replaces = old !== undefined && resolve(old) !== resolve(verified.root) ? old : undefined;
  return { kind: "record", path: verified.root, worktree: location.worktree, ...(replaces !== undefined ? { replaces } : {}) };
}

/**
 * Records `repo` at `path`, replacing any earlier binding, whatever its letter case. An unreadable existing file is returned as a problem and
 * left untouched. The write is atomic. Returns a problem, or `undefined`.
 */
export function writeBinding(file: string, repo: string, path: string, now: Date): string | undefined {
  const read = readBindings(file);
  if (!read.ok) return read.problem;
  const lower = repo.toLowerCase();
  const kept = Object.entries(read.file.bindings).filter(([name]) => name.toLowerCase() !== lower);
  const content: BindingsFile = { bindings: { ...Object.fromEntries(kept), [repo]: { path, boundAt: now.toISOString() } } };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(content, null, 2)}\n`);
    renameSync(tmp, file);
    return undefined;
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Best effort: the write failure below is the one worth reporting.
    }
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Where to clone a missing repo: the most common parent folder among existing bindings (ties to the most recent
 * binding), else the folder beside the repo we stand in (a worktree's own parent is a worktree container, so its main
 * checkout's parent is used), else `cwd`.
 */
export function defaultCloneParent(bindings: BindingsFile, here: GitLocation | undefined, cwd: string): string {
  const parents = new Map<string, { count: number; latest: number }>();
  for (const { path, boundAt } of Object.values(bindings.bindings)) {
    const parent = dirname(path);
    const time = Date.parse(boundAt);
    const seen = parents.get(parent) ?? { count: 0, latest: Number.NEGATIVE_INFINITY };
    parents.set(parent, { count: seen.count + 1, latest: Math.max(seen.latest, Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time) });
  }
  let best: string | undefined;
  let bestStats = { count: 0, latest: Number.NEGATIVE_INFINITY };
  for (const [parent, stats] of parents) {
    if (stats.count > bestStats.count || (stats.count === bestStats.count && stats.latest > bestStats.latest)) {
      best = parent;
      bestStats = stats;
    }
  }
  if (best !== undefined) return best;
  if (here) {
    const base = here.worktree ? here.mainCheckout : here.root;
    if (base) return dirname(base);
  }
  return cwd;
}

const nonEmptyDirectory = (target: string): boolean => {
  if (!existsSync(target)) return false;
  try {
    return !statSync(target).isDirectory() || readdirSync(target).length > 0;
  } catch {
    return true;
  }
};

/**
 * Clones a GitHub remote into `target` without ever prompting on the terminal: askpass and credential prompts are
 * off, and `ssh` runs in BatchMode unless the person has chosen their own ssh command. `target` must be absolute, so
 * a clone can never land in the neutral folder git runs from. Never throws; failures come
 * back as plain problems.
 */
export async function cloneRepo(o: {
  remote: string;
  target: string;
  env: NodeJS.ProcessEnv;
  run?: RunCommand;
}): Promise<{ ok: true } | { ok: false; problem: string }> {
  const run = o.run ?? runCommand;
  if (!REMOTE.test(o.remote)) return { ok: false, problem: "that isn't a GitHub repo address" };
  if (!isAbsolute(o.target)) return { ok: false, problem: "that folder must be an absolute path" };
  if (nonEmptyDirectory(o.target)) return { ok: false, problem: "that folder already exists and isn't empty" };

  const env = await promptlessGitEnv(o.env, run);
  const result = await run("git", ["clone", "--", o.remote, o.target], { cwd: neutralCwd(), env, timeoutMs: CLONE_TIMEOUT_MS });
  if (result.missing) return { ok: false, problem: "git isn't installed; install git to clone" };
  if (result.code === null) return { ok: false, problem: "the clone timed out" };
  if (result.code === 0) return { ok: true };
  if (SIGN_IN.test(result.stderr)) {
    return {
      ok: false,
      problem: "git couldn't sign in to GitHub without a prompt; set up your SSH key or GitHub credentials, then try again",
    };
  }
  const last = result.stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
  return { ok: false, problem: (last && sanitizeRegistryText(last, 160)) || "git couldn't clone the repo" };
}

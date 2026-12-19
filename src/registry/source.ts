/**
 * Rad Agent's own write-only clone of the registry and everything run in it: git, the registry's npm scripts, the
 * commit and the push. Reads never use the clone. The registry's scripts are another repo's code, so they run only for
 * a change the person asked for, inside a marked window (`inScriptsWindow`), with no GitHub token in their environment.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SourceTree } from "./change.js";
import { CODEOWNERS_PATHS } from "./codeowners.js";
import { remoteIdentity } from "./identity.js";
import { findGitLocation } from "./location.js";
import { validGithub } from "./model.js";
import { gitEnv, neutralCwd, promptlessGitEnv, runCommand, type RunCommand, type RunResult } from "../github/run.js";
import { writeAtomic, type RegistryFiles } from "./store.js";
import { sanitizeRegistryText } from "./text.js";
import { PRODUCT } from "../product.js";

/** The program and leading arguments that make "npm". */
export interface NpmCommand {
  file: string;
  args: string[];
}

export interface SourceEnv {
  env: NodeJS.ProcessEnv;
  files: RegistryFiles;
  /** The registry's `owner/name`. */
  registry: string;
  run?: RunCommand;
  /** Defaults to the npm bundled beside the running Node (`defaultNpm`). */
  npm?: NpmCommand;
}

export interface SourceProblem {
  ok: false;
  step: "git" | "clone" | "install" | "validate" | "site" | "commit" | "push";
  text: string;
  /** The registry script's own output, sanitized, for the person to read. */
  output?: string[];
  /** A process was killed on its timeout; whatever it started may still be running. */
  timedOut?: true;
}

type Done = { ok: true } | SourceProblem;

const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
const PUSH_TIMEOUT_MS = 5 * 60 * 1000;
const GIT_TIMEOUT_MS = 30 * 1000;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const SCRIPT_TIMEOUT_MS = 2 * 60 * 1000;
const LOCK_STALE_MS = 30 * 60 * 1000;
const OUTPUT_LINES = 40;
const OUTPUT_LINE_CHARS = 300;
const STDERR_CHARS = 160;
const TOKEN_VARIABLES = new Set(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]);

const SOURCE_SIGN_IN = /Permission denied|Host key verification failed|Authentication failed|could not read Username/i;
export const NO_GIT = "git isn't installed; shared changes need git";
const NO_SIGN_IN =
  "git couldn't sign in to GitHub without a prompt; set up your git credentials for github.com (for example `gh auth setup-git`), then try again";
const NOT_REPLACED = "the registry clone couldn't be replaced; close anything using it and try again";
const NO_NPM = `npm wasn't found next to ${PRODUCT.name}'s Node; shared changes need npm to run the registry's own checks`;
const TIMED_OUT = "git took too long and was stopped; try again";

const problem = (step: SourceProblem["step"], text: string, extra: Pick<SourceProblem, "output" | "timedOut"> = {}): SourceProblem => ({
  ok: false,
  step,
  text,
  ...extra,
});

/** A failed git result in the person's words: git missing, no way to sign in without a prompt, else git's last stderr line. */
function gitProblem(step: SourceProblem["step"], result: RunResult): SourceProblem {
  if (result.missing) return problem("git", NO_GIT);
  if (result.code === null) return problem(step, TIMED_OUT);
  if (SOURCE_SIGN_IN.test(result.stderr)) return problem(step, NO_SIGN_IN);
  const last = result.stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
  return problem(step, (last && sanitizeRegistryText(last, STDERR_CHARS)) || "git failed");
}

type Git = (args: string[], timeoutMs: number) => Promise<RunResult>;

/** Runs git from a neutral folder with prompts off; the prompt-off environment is worked out once per runner. */
export function gitRunner(o: SourceEnv): Git {
  const run = o.run ?? runCommand;
  let env: Promise<NodeJS.ProcessEnv> | undefined;
  return async (args, timeoutMs) => run("git", args, { cwd: neutralCwd(), env: await (env ??= promptlessGitEnv(o.env, run)), timeoutMs });
}

/** `git -C <dir>`: safe because `git clone` wrote the clone's own `.git/config` and hooks, and a scripts window ends by checking they are unchanged. */
const inClone =
  (git: Git, dir: string): Git =>
  (args, timeoutMs) =>
    git(["-C", dir, ...args], timeoutMs);

const insideOf = (parent: string, child: string): boolean => {
  const path = relative(resolve(parent), resolve(child));
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

/** Removes the clone, only ever from inside the registry folder. False when it could not be removed (a Windows file lock, say). */
function removeClone(files: RegistryFiles): boolean {
  if (!insideOf(files.dir, files.source)) return false;
  try {
    rmSync(files.source, { recursive: true, force: true, maxRetries: 3 });
    return !existsSync(files.source);
  } catch {
    return false;
  }
}

function removeMarker(files: RegistryFiles): boolean {
  try {
    rmSync(files.sourceScripts, { force: true });
    return !existsSync(files.sourceScripts);
  } catch {
    return false;
  }
}

/** The clone is missing, not a plain git folder, of another registry, or may have been tampered with by scripts that were interrupted. */
function needsReplacing(o: SourceEnv, dir: string): boolean {
  if (existsSync(o.files.sourceScripts)) return true;
  try {
    if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, ".git")).isDirectory()) return true;
  } catch {
    return true;
  }
  const location = findGitLocation(dir);
  if (!location || location.worktree) return true;
  const wanted = o.registry.toLowerCase();
  const origins = location.remotes.filter((remote) => remote.name === "origin");
  return origins.length === 0 || !origins.every((remote) => remoteIdentity(remote.url) === wanted);
}

async function freshClone(o: SourceEnv, git: Git, dir: string): Promise<Done> {
  if (!validGithub(o.registry)) return problem("clone", "the registry setting isn't a GitHub owner/name");
  if (!removeClone(o.files)) return problem("clone", NOT_REPLACED);
  const url = `https://github.com/${o.registry}.git`;
  const result = await git(["clone", "--origin", "origin", "--no-tags", "--", url, dir], CLONE_TIMEOUT_MS);
  if (result.code !== 0) return gitProblem("clone", result);
  removeMarker(o.files);
  return { ok: true };
}

/** Puts the clone on a clean `origin/main`, keeping ignored files such as `node_modules`. Never `clean -x`. */
async function resetToMain(git: Git, dir: string, fetched: boolean): Promise<{ ok: true } | { ok: false; problem: SourceProblem; retry: boolean }> {
  const steps: Array<[string[], number]> = [
    ...(fetched ? [] : [[["fetch", "--prune", "--no-tags", "origin", "main"], FETCH_TIMEOUT_MS] as [string[], number]]),
    [["checkout", "--force", "-B", "main", "origin/main"], GIT_TIMEOUT_MS],
    [["clean", "-fd"], GIT_TIMEOUT_MS],
  ];
  const inside = inClone(git, dir);
  for (const [args, timeoutMs] of steps) {
    const result = await inside(args, timeoutMs);
    if (result.code === 0) continue;
    return { ok: false, problem: gitProblem("clone", result), retry: !result.missing && !SOURCE_SIGN_IN.test(result.stderr) };
  }
  return { ok: true };
}

/**
 * Makes the clone at `files.source` a clean `origin/main` of `registry` and returns its folder. A clone that is
 * missing, damaged, of another registry, or marked by an interrupted scripts window is removed first, before any git
 * runs in it. A reset that fails for any reason but sign-in or a missing git is retried once on a fresh clone.
 */
export async function syncSource(o: SourceEnv): Promise<{ ok: true; dir: string } | SourceProblem> {
  const git = gitRunner(o);
  const dir = resolve(o.files.source);
  let fresh = false;
  if (needsReplacing(o, dir)) {
    const cloned = await freshClone(o, git, dir);
    if (!cloned.ok) return cloned;
    fresh = true;
  }
  const reset = await resetToMain(git, dir, fresh);
  if (reset.ok) return { ok: true, dir };
  if (fresh || !reset.retry) return reset.problem;
  const cloned = await freshClone(o, git, dir);
  if (!cloned.ok) return cloned;
  const again = await resetToMain(git, dir, true);
  return again.ok ? { ok: true, dir } : again.problem;
}

// ---- the cross-process lock ----

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** The holder is gone, or the lock is older than 30 minutes. A lock that can't be read falls back to its file time. */
function lockIsStale(file: string, now: Date): boolean {
  let held: unknown;
  try {
    held = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    held = undefined;
  }
  if (isRecord(held) && typeof held.pid === "number" && Number.isInteger(held.pid) && held.pid > 0 && !alive(held.pid)) return true;
  const at = isRecord(held) && typeof held.at === "string" ? Date.parse(held.at) : Number.NaN;
  if (Number.isFinite(at)) return now.getTime() - at > LOCK_STALE_MS;
  try {
    return now.getTime() - statSync(file).mtimeMs > LOCK_STALE_MS;
  } catch {
    return true;
  }
}

/**
 * Takes the lock every Rad Agent process on this machine honours before it touches the clone. Held across the
 * person's confirm dialog, so nothing resets the clone between commit and push. `release` is idempotent and never
 * removes a lock another process has since taken over.
 */
export function acquireSourceLock(files: RegistryFiles, now: Date): { ok: true; release(): void } | { ok: false } {
  const body = `${JSON.stringify({ pid: process.pid, at: now.toISOString() })}\n`;
  const create = (): "created" | "exists" | "failed" => {
    try {
      writeFileSync(files.sourceLock, body, { flag: "wx" });
      return "created";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EEXIST" ? "exists" : "failed";
    }
  };
  try {
    mkdirSync(files.dir, { recursive: true });
  } catch {
    return { ok: false };
  }
  let state = create();
  if (state === "exists" && lockIsStale(files.sourceLock, now)) {
    try {
      rmSync(files.sourceLock, { force: true });
    } catch {
      return { ok: false };
    }
    state = create();
  }
  if (state !== "created") return { ok: false };
  let released = false;
  return {
    ok: true,
    release() {
      if (released) return;
      released = true;
      try {
        if (readFileSync(files.sourceLock, "utf8") === body) rmSync(files.sourceLock, { force: true });
      } catch {
        // Best effort: a lock that is already gone needs no release, and a stale one expires on its own.
      }
    },
  };
}

// ---- npm and the registry's scripts ----

/**
 * npm run through Node, never `npm.cmd` (which `shell: false` can't start on Windows): the `npm-cli.js` bundled beside
 * `execPath`. `undefined` when it isn't there. In a packaged build `execPath` is the bundled Node, and the same rule
 * finds the npm that ships with it.
 */
export function defaultNpm(execPath = process.execPath, platform = process.platform): NpmCommand | undefined {
  const cli =
    platform === "win32"
      ? join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js")
      : join(dirname(dirname(execPath)), "lib", "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(cli) ? { file: execPath, args: [cli] } : undefined;
}

/**
 * The environment the registry's scripts run in: git's own sanitized environment without any GitHub token, and
 * `execPath`'s folder first on `PATH` so npm and Node are the same Node. The `PATH` key is matched ignoring case
 * (Windows uses `Path`).
 */
export function scriptEnv(env: NodeJS.ProcessEnv, execPath = process.execPath): NodeJS.ProcessEnv {
  const nodeDir = dirname(execPath);
  const copy: NodeJS.ProcessEnv = {};
  let hasPath = false;
  for (const [name, value] of Object.entries(gitEnv(env))) {
    const upper = name.toUpperCase();
    if (TOKEN_VARIABLES.has(upper)) continue;
    if (upper === "PATH") {
      hasPath = true;
      copy[name] = value ? `${nodeDir}${delimiter}${value}` : nodeDir;
    } else {
      copy[name] = value;
    }
  }
  if (!hasPath) copy.PATH = nodeDir;
  return copy;
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

function recordedLockHash(file: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isRecord(parsed) && typeof parsed.lockHash === "string" ? parsed.lockHash : undefined;
  } catch {
    return undefined;
  }
}

/** The script's own lines for the person: stderr then stdout, each sanitized, blanks dropped, the first 40. */
function outputLines(result: RunResult): string[] {
  return [...result.stderr.split(/\r?\n/), ...result.stdout.split(/\r?\n/)]
    .map((line) => sanitizeRegistryText(line, OUTPUT_LINE_CHARS))
    .filter((line) => line !== "")
    .slice(0, OUTPUT_LINES);
}

async function runNpm(o: SourceEnv, dir: string, step: "install" | "validate" | "site", args: string[], timeoutMs: number, failure: string): Promise<Done> {
  const npm = o.npm ?? defaultNpm();
  if (!npm) return problem(step, NO_NPM);
  const run = o.run ?? runCommand;
  const result = await run(npm.file, [...npm.args, ...args], { cwd: dir, env: scriptEnv(o.env), timeoutMs });
  if (result.code === 0) return { ok: true };
  if (result.missing) return problem(step, NO_NPM);
  if (result.code === null) return problem(step, `${failure} didn't finish in time and was stopped`, { timedOut: true });
  return problem(step, `${failure} failed`, { output: outputLines(result) });
}

/**
 * `npm ci --ignore-scripts` in the clone, only when `node_modules` is missing or `package-lock.json` is not the one
 * last installed from. The lock's hash is recorded in `files.sourceInstall` after a successful install.
 */
export async function installDeps(o: SourceEnv, dir: string): Promise<Done> {
  const lock = join(dir, "package-lock.json");
  let lockHash: string | undefined;
  try {
    lockHash = sha256(readFileSync(lock));
  } catch {
    lockHash = undefined;
  }
  if (lockHash !== undefined && existsSync(join(dir, "node_modules")) && recordedLockHash(o.files.sourceInstall) === lockHash) return { ok: true };
  const installed = await runNpm(
    o,
    dir,
    "install",
    ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier"],
    INSTALL_TIMEOUT_MS,
    "installing the registry's tools (npm ci)",
  );
  if (installed.ok && lockHash !== undefined) {
    // A failed write only means the next change installs again.
    writeAtomic(o.files.sourceInstall, o.files.dir, `${JSON.stringify({ lockHash }, null, 2)}\n`);
  }
  return installed;
}

/** `npm run <name> --ignore-scripts` in the clone: the named script runs, and no `pre` or `post` hook does. */
export function runRegistryScript(o: SourceEnv, dir: string, name: "validate" | "site"): Promise<Done> {
  return runNpm(o, dir, name, ["run", name, "--ignore-scripts"], SCRIPT_TIMEOUT_MS, `the registry's npm run ${name}`);
}

// ---- the scripts window ----

const readIfPresent = (file: string): Buffer | undefined => {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/**
 * A sha256 over `.git/config` and every file in `.git/hooks` not ending `.sample` (names, kinds and contents): the
 * clone's git settings, which a registry script must not change. Throws on a file it can't read.
 */
export function gitSettingsDigest(dir: string): string {
  const hash = createHash("sha256");
  const add = (name: string, body: Buffer | string): void => {
    const bytes = Buffer.from(body);
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  };
  const config = readIfPresent(join(dir, ".git", "config"));
  add(config ? "config" : "no-config", config ?? "");
  const hooks = join(dir, ".git", "hooks");
  let names: string[] = [];
  try {
    names = readdirSync(hooks).filter((name) => !name.endsWith(".sample")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const name of names) {
    const path = join(hooks, name);
    const stats = lstatSync(path);
    const mode = stats.mode & 0o111;
    if (stats.isSymbolicLink()) add(`hook-link:${name}:${mode}`, readlinkSync(path));
    else if (stats.isFile()) add(`hook:${name}:${mode}`, readFileSync(path));
    else add(`hook-other:${name}`, "");
  }
  return hash.digest("hex");
}

/**
 * Ends a scripts window. Same git settings and no timeout: the marker goes. Different settings (or settings that can't
 * be read): the clone goes first and the marker only after it, and the person is told nothing was committed. A script
 * that timed out leaves the marker whatever the digest says, because only the direct child was killed and a
 * grandchild may still write.
 */
function closeWindow(files: RegistryFiles, dir: string, before: string, timedOut: boolean): SourceProblem | undefined {
  let unchanged = false;
  try {
    unchanged = gitSettingsDigest(dir) === before;
  } catch {
    unchanged = false;
  }
  if (unchanged) {
    if (!timedOut) removeMarker(files);
    return undefined;
  }
  const removed = removeClone(files);
  if (removed && !timedOut) removeMarker(files);
  return problem("clone", "the registry's scripts changed the clone's git settings; nothing was committed");
}

/**
 * Runs `scripts` (the only code in the clone that isn't ours) between a snapshot of the clone's git settings and a
 * comparison on every exit. A marker (`files.sourceScripts`) is written first and removed only by a clean comparison, so
 * a crash in between makes the next `syncSource` replace the clone before any git runs in it. A change to the settings
 * is a `clone` problem that overrides whatever the scripts reported.
 */
export async function inScriptsWindow(o: SourceEnv, dir: string, scripts: () => Promise<Done>): Promise<Done> {
  let before: string;
  try {
    before = gitSettingsDigest(dir);
    mkdirSync(o.files.dir, { recursive: true });
    writeFileSync(o.files.sourceScripts, `${process.pid}\n`);
  } catch {
    return problem("clone", "the registry clone couldn't be made ready for the registry's scripts; nothing was committed");
  }
  let outcome: Done | undefined;
  let tampered: SourceProblem | undefined;
  try {
    outcome = await scripts();
  } finally {
    tampered = closeWindow(o.files, dir, before, outcome === undefined || (!outcome.ok && outcome.timedOut === true));
  }
  return tampered ?? outcome;
}

// ---- reading and writing the tree, commit and push ----

const isRegistryPath = (path: string): boolean =>
  path.startsWith("registry/") && path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\\"));

const isRealFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

function ymlUnder(root: string, prefix: string, found: string[]): void {
  let entries;
  try {
    entries = readdirSync(join(root, ...prefix.split("/")), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) ymlUnder(root, path, found);
    else if (entry.isFile() && entry.name.endsWith(".yml")) found.push(path);
  }
}

/** `registry/**` `.yml` files of the clone, read from disk. A symlink is neither listed nor read. */
export function sourceTree(dir: string): SourceTree {
  return {
    files() {
      const found: string[] = [];
      ymlUnder(dir, "registry", found);
      return found.sort();
    },
    read(path) {
      if (!isRegistryPath(path)) return undefined;
      const file = join(dir, ...path.split("/"));
      if (!isRealFile(file)) return undefined;
      try {
        return readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Writes each file of a planned change into the clone. Returns a problem in plain words, or `undefined`. A path that
 * would land outside the clone, or through a symlink, is refused.
 */
export function writeTree(dir: string, writes: Array<{ path: string; text: string }>): string | undefined {
  try {
    const root = realpathSync(dir);
    for (const { path, text } of writes) {
      const shown = sanitizeRegistryText(path, 200);
      if (!isRegistryPath(path)) return `${shown} is not a path ${PRODUCT.name} will write`;
      const target = join(root, ...path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      if (!insideOf(root, realpathSync(dirname(target)))) return `${shown} is not inside the registry clone`;
      if (existsSync(target) && !isRealFile(target)) return `${shown} is not a plain file`;
      writeFileSync(target, text);
    }
    return undefined;
  } catch (error) {
    return `couldn't write the registry files: ${sanitizeRegistryText(error instanceof Error ? error.message : String(error), 160)}`;
  }
}

/** The text of the clone's CODEOWNERS file, where GitHub looks for it, or `undefined`. */
export function readCodeowners(dir: string): string | undefined {
  for (const path of CODEOWNERS_PATHS) {
    const file = join(dir, ...path.split("/"));
    if (!isRealFile(file)) continue;
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Commits the clone's changes on a new `branch` with the person's own git identity, and lists the files it touched
 * (posix paths). Only the `planned` paths and files under `site/` may be committed: anything else the registry's
 * scripts or the clone left behind, or a planned path git doesn't see changed, is refused before the commit. Git hooks
 * run as they would for the person: no `--no-verify`. An empty change is a problem.
 */
export async function commitChange(
  o: SourceEnv,
  dir: string,
  branch: string,
  message: { title: string; body: string },
  planned: string[],
): Promise<{ ok: true; files: string[] } | SourceProblem> {
  const git = inClone(gitRunner(o), dir);
  const checkout = await git(["checkout", "-b", branch], GIT_TIMEOUT_MS);
  if (checkout.code !== 0) return gitProblem("commit", checkout);
  const added = await git(["add", "-A"], GIT_TIMEOUT_MS);
  if (added.code !== 0) return gitProblem("commit", added);
  const staged = await git(["diff", "--cached", "--name-only", "--no-renames", "-z"], GIT_TIMEOUT_MS);
  if (staged.code !== 0) return gitProblem("commit", staged);
  const files = staged.stdout.split("\0").filter((file) => file !== "");
  if (files.length === 0) return problem("commit", "that change makes no difference to the registry");
  const stray = files.find((file) => !planned.includes(file) && !file.startsWith("site/"));
  if (stray !== undefined) return problem("commit", `${sanitizeRegistryText(stray, 200)} changed but isn't part of this change; nothing was committed`);
  const missing = planned.find((path) => !files.includes(path));
  if (missing !== undefined) return problem("commit", `${sanitizeRegistryText(missing, 200)} didn't change as planned; nothing was committed`);
  const committed = await git(["commit", "-m", message.title, "-m", message.body], GIT_TIMEOUT_MS);
  if (committed.code !== 0) return gitProblem("commit", committed);
  return { ok: true, files };
}

/** Pushes `branch` to `origin` and sets it as upstream. */
export async function pushBranch(o: SourceEnv, dir: string, branch: string): Promise<Done> {
  const pushed = await inClone(gitRunner(o), dir)(["push", "--set-upstream", "origin", branch], PUSH_TIMEOUT_MS);
  return pushed.code === 0 ? { ok: true } : gitProblem("push", pushed);
}

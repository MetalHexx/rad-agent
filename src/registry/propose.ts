/**
 * Turns one shared-registry change into a validated pull request in two steps the shell can put a confirm dialog
 * between: `prepareChange` (checks, edit, the registry's own scripts, commit, ownership) and `openChange` (push and open
 * the pull request). Nothing here touches the published copy, the personal file or the person's own folders, and the
 * GitHub token is borrowed per call and never reaches a child process or a text.
 */
import { resolve } from "node:path";
import { PRODUCT } from "../product.js";
import { ownershipOf, type Ownership } from "./codeowners.js";
import { planChange, type Change, type PlannedChange } from "./change.js";
import { borrowGitHubToken } from "./credentials.js";
import { RegistryFetchError, fetchLogin, fetchRepoAccess, fetchTeamMembership, openPull, type FetchLike, type GitHubSource } from "./github.js";
import { pullUrl } from "./personal.js";
import { gitEnv, neutralCwd, runCommand } from "./run.js";
import {
  NO_GIT,
  acquireSourceLock,
  commitChange,
  inScriptsWindow,
  installDeps,
  pushBranch,
  readCodeowners,
  runRegistryScript,
  sourceTree,
  syncSource,
  writeTree,
  type SourceEnv,
  type SourceProblem,
} from "./source.js";
import { sanitizeRegistryText } from "./text.js";

export interface ProposeEnv extends SourceEnv {
  apiBase: string;
  fetch?: FetchLike;
  now: Date;
}

export type ProposeFailure = {
  ok: false;
  step: "git" | "identity" | "sign-in" | "access" | "clone" | "edit" | "install" | "validate" | "site" | "commit" | "push" | "pull-request";
  text: string;
  output?: string[];
};

export interface Prepared {
  change: Change;
  plan: PlannedChange;
  branch: string;
  /** Every file the commit touches, posix. */
  files: string[];
  ownership: Ownership;
  login: string;
  /** Frees the cross-process lock the clone is held under. Idempotent; call it when the person declines. */
  release(): void;
}

const GIT_TIMEOUT_MS = 30 * 1000;
const NO_IDENTITY = "git needs your name and email; set user.name and user.email";
const NO_SIGN_IN = "sign in to GitHub first: set GH_TOKEN or run gh auth login";
const BUSY = "another shared change is being prepared on this machine; try again when it finishes";
const CHECKED = "Checked with the registry's npm run validate; site pages regenerated with npm run site.";

const GITHUB_WORDS: Record<RegistryFetchError["kind"], string> = {
  unreachable: "couldn't reach GitHub",
  access: "GitHub didn't accept your sign-in",
  "not-found": "not found, or no access to it",
  "too-large": "GitHub answered with an error",
  "bad-response": "GitHub answered with an error",
};

const fail = (step: ProposeFailure["step"], text: string, output?: string[]): ProposeFailure => ({
  ok: false,
  step,
  text,
  ...(output ? { output } : {}),
});

const fromSource = (found: SourceProblem): ProposeFailure => fail(found.step, found.text, found.output);

const wordsFor = (error: unknown): string => GITHUB_WORDS[error instanceof RegistryFetchError ? error.kind : "bad-response"];

/** The preflight that needs no token and no clone: git, and the identity its commits will carry. */
async function checkGit(o: ProposeEnv): Promise<ProposeFailure | undefined> {
  const run = o.run ?? runCommand;
  const env = gitEnv(o.env);
  const git = (args: string[]) => run("git", args, { cwd: neutralCwd(), env, timeoutMs: GIT_TIMEOUT_MS });
  const version = await git(["--version"]);
  if (version.code !== 0) return fail("git", NO_GIT);
  for (const key of ["user.name", "user.email"]) {
    const value = await git(["config", "--get", key]);
    if (value.code !== 0 || value.stdout.trim() === "") return fail("identity", NO_IDENTITY);
  }
  return undefined;
}

/** Whether the person can push to the registry, and who they are. */
async function checkAccess(o: ProposeEnv, src: GitHubSource): Promise<{ ok: true; login: string } | ProposeFailure> {
  const registry = sanitizeRegistryText(o.registry, 140);
  let push: boolean;
  try {
    push = (await fetchRepoAccess(src)).push;
  } catch (error) {
    if (error instanceof RegistryFetchError && error.kind === "access") return fail("sign-in", `${wordsFor(error)}: set GH_TOKEN or run gh auth login`);
    if (error instanceof RegistryFetchError && error.kind === "not-found") return fail("access", noAccess(registry));
    return fail("access", `couldn't check your access to ${registry}: ${wordsFor(error)}`);
  }
  if (!push) return fail("access", noAccess(registry));
  try {
    return { ok: true, login: await fetchLogin(src) };
  } catch (error) {
    return fail("access", `couldn't find out who you are on GitHub: ${wordsFor(error)}`);
  }
}

const noAccess = (registry: string): string => `you can't push to ${registry}; ask its owner for access, or keep the entry personal`;

/** `yyyymmdd-hhmmss`, UTC. */
function stampOf(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`;
}

const bodyOf = (plan: PlannedChange): string => `${plan.summary.join("\n")}\n\n${CHECKED}`;

/** Steps 4 to 11 of `prepareChange`, run with the lock held. */
async function prepareInClone(change: Change, o: ProposeEnv, src: GitHubSource, login: string): Promise<Omit<Prepared, "release"> | ProposeFailure> {
  const synced = await syncSource(o);
  if (!synced.ok) return fromSource(synced);
  const dir = synced.dir;

  const codeowners = readCodeowners(dir);
  const planned = planChange(change, sourceTree(dir));
  if (!planned.ok) return fail("edit", planned.problem);
  const plan = planned.plan;
  const written = writeTree(dir, plan.writes);
  if (written !== undefined) return fail("edit", written);

  const scripts = await inScriptsWindow(o, dir, async () => {
    const installed = await installDeps(o, dir);
    if (!installed.ok) return installed;
    const validated = await runRegistryScript(o, dir, "validate");
    if (!validated.ok) return validated;
    return runRegistryScript(o, dir, "site");
  });
  if (!scripts.ok) return fromSource(scripts);

  const branch = `${PRODUCT.command}/${plan.branchWords}-${stampOf(o.now)}`;
  const committed = await commitChange(o, dir, branch, { title: plan.title, body: bodyOf(plan) });
  if (!committed.ok) return fromSource(committed);

  const ownership = await ownershipOf(codeowners, committed.files, {
    login,
    teamMember: (team) => fetchTeamMembership(src, team, login).catch(() => "unconfirmed" as const),
  });
  return { change, plan, branch, files: committed.files, ownership, login };
}

/**
 * Checks git, the person's identity, their GitHub sign-in and push access; then, in Rad Agent's own clone, applies the
 * change, installs the registry's tools, runs its `validate` and `site` scripts and commits on a new branch. Stops at
 * the first failure. On success the clone stays locked (see `Prepared.release`) until `openChange` or `release()`.
 */
export async function prepareChange(change: Change, o: ProposeEnv): Promise<{ ok: true; prepared: Prepared } | ProposeFailure> {
  const unready = await checkGit(o);
  if (unready) return unready;

  const token = await borrowGitHubToken(o.env, o.run);
  if (token === undefined) return fail("sign-in", NO_SIGN_IN);
  const src: GitHubSource = { apiBase: o.apiBase, repo: o.registry, token, ...(o.fetch ? { fetch: o.fetch } : {}) };
  const access = await checkAccess(o, src);
  if (!access.ok) return access;

  const lock = acquireSourceLock(o.files, o.now);
  if (!lock.ok) return fail("clone", BUSY);
  let handedOver = false;
  try {
    const built = await prepareInClone(change, o, src, access.login);
    if ("ok" in built) return built;
    handedOver = true;
    return { ok: true, prepared: { ...built, release: lock.release } };
  } finally {
    if (!handedOver) lock.release();
  }
}

/**
 * Pushes the prepared branch and opens the pull request against `main`. Always frees the lock. When only the pull
 * request fails, the text says the branch was pushed and names it.
 */
export async function openChange(prepared: Prepared, o: ProposeEnv): Promise<{ ok: true; number: number; url: string } | ProposeFailure> {
  try {
    const token = await borrowGitHubToken(o.env, o.run);
    if (token === undefined) return fail("sign-in", NO_SIGN_IN);
    const pushed = await pushBranch(o, resolve(o.files.source), prepared.branch);
    if (!pushed.ok) return fromSource(pushed);
    const src: GitHubSource = { apiBase: o.apiBase, repo: o.registry, token, ...(o.fetch ? { fetch: o.fetch } : {}) };
    try {
      const number = await openPull(src, { title: prepared.plan.title, body: bodyOf(prepared.plan), head: prepared.branch, base: "main" });
      return { ok: true, number, url: pullUrl(o.registry, number) };
    } catch (error) {
      return fail(
        "pull-request",
        `the branch ${prepared.branch} was pushed to ${sanitizeRegistryText(o.registry, 140)}, but the pull request couldn't be opened (${wordsFor(error)}); open one from that branch by hand`,
      );
    }
  } finally {
    prepared.release();
  }
}

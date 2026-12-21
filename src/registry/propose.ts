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
import type { RepoFields } from "./checks.js";
import { borrowGitHubToken } from "../github/credentials.js";
import { GitHubError, fetchErrorWords, type FetchLike, type GitHubSource } from "../github/client.js";
import { openPull } from "../github/pulls.js";
import { fetchLogin, fetchRepoAccess, fetchTeamMembership } from "../github/repos.js";
import { pullUrl } from "./personal.js";
import {
  NO_GIT,
  acquireSourceLock,
  commitChange,
  gitRunner,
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
import { MAX_REASON, sanitizeRegistryText } from "./text.js";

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

const fail = (step: ProposeFailure["step"], text: string, output?: string[]): ProposeFailure => ({
  ok: false,
  step,
  text,
  ...(output ? { output } : {}),
});

const fromSource = (found: SourceProblem): ProposeFailure => fail(found.step, found.text, found.output);

/** The preflight that needs no token and no clone: git, and the identity its commits will carry. */
async function checkGit(o: ProposeEnv): Promise<ProposeFailure | undefined> {
  const run = gitRunner(o);
  const git = (args: string[]) => run(args, GIT_TIMEOUT_MS);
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
    if (error instanceof GitHubError && error.kind === "access") return fail("sign-in", fetchErrorWords(error));
    if (error instanceof GitHubError && error.kind === "not-found") return fail("access", noAccess(registry));
    return fail("access", `couldn't check your access to ${registry}: ${fetchErrorWords(error)}`);
  }
  if (!push) return fail("access", noAccess(registry));
  try {
    return { ok: true, login: await fetchLogin(src) };
  } catch (error) {
    return fail("access", `couldn't find out who you are on GitHub: ${fetchErrorWords(error)}`);
  }
}

const noAccess = (registry: string): string => `you can't push to ${registry}; ask its owner for access, or keep the entry personal`;

/** `yyyymmdd-hhmmss`, UTC. */
function stampOf(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`;
}

/** The commit's message body. The pull request has its own, `pullBody`. */
const bodyOf = (plan: PlannedChange): string => `${plan.summary.join("\n")}\n\n${CHECKED}`;

const MAX_LINE = 300;
const MAX_NAME = 200;
const MAX_GITHUB = 140;
const MAX_DESCRIPTION = 500;
const MAX_FILES_LISTED = 25;
const MAX_OWNERS_LISTED = 5;
const MAX_SUMMARY_LISTED = 40;
const MAX_REPOS_LISTED = 15;
/** GitHub refuses a description over 65,536 characters; the lists above keep every real change far below it. */
const MAX_BODY = 60_000;

/**
 * Registry and entry text as an inline code span: sanitized and capped, so GitHub shows it as it is and links no
 * `@mention` or `#number` in it, and the backtick (which would end the span) is turned into an apostrophe.
 */
const code = (text: string, max: number): string => `\`${sanitizeRegistryText(text, max).replace(/`/g, "'")}\``;

const field = (label: string, value: string, max: number): string => `- ${label}: ${code(value, max)}`;

const repoLines = (repo: RepoFields): string[] => [
  field("GitHub", repo.github, MAX_GITHUB),
  field("Remote", repo.remote, MAX_LINE),
  field("Default branch", repo.defaultBranch, MAX_NAME),
  field("Description", repo.description, MAX_DESCRIPTION),
];

/** The entry the change adds or changes, one line per field. */
function entryLines(change: Change): string[] {
  switch (change.kind) {
    case "add-repo":
      return [field("Repo", change.repo.name, MAX_NAME), field("Domain", change.repo.domain, MAX_NAME), ...repoLines(change.repo)];
    case "add-domain": {
      const { domain, repos } = change;
      return [
        field("Domain", domain.name, MAX_NAME),
        field("Umbrella", domain.umbrella, MAX_NAME),
        ...(domain.ownerTeam !== undefined ? [field("Owner team", domain.ownerTeam, MAX_LINE)] : []),
        field("Description", domain.description, MAX_DESCRIPTION),
        ...repos.slice(0, MAX_REPOS_LISTED).flatMap((repo) => [field("Repo", repo.name, MAX_NAME), ...repoLines(repo).map((line) => `  ${line}`)]),
        ...(repos.length > MAX_REPOS_LISTED ? [`- And ${repos.length - MAX_REPOS_LISTED} more repos: ${codeList(repos.slice(MAX_REPOS_LISTED).map((repo) => repo.name), MAX_NAME, MAX_FILES_LISTED)}`] : []),
      ];
    }
    case "edit-repo":
      return [
        field("Repo", change.name, MAX_NAME),
        ...(change.fields.github !== undefined ? [field("GitHub", change.fields.github, MAX_GITHUB)] : []),
        ...(change.fields.remote !== undefined ? [field("Remote", change.fields.remote, MAX_LINE)] : []),
        ...(change.fields.defaultBranch !== undefined ? [field("Default branch", change.fields.defaultBranch, MAX_NAME)] : []),
        ...(change.fields.description !== undefined ? [field("Description", change.fields.description, MAX_DESCRIPTION)] : []),
      ];
    case "move-repo":
      return [field("Repo", change.name, MAX_NAME), field("Moves to domain", change.to, MAX_NAME)];
    case "remove-repo":
      return [field("Repo", change.name, MAX_NAME)];
    case "edit-domain":
      return [field("Domain", change.name, MAX_NAME), field("Description", change.description, MAX_DESCRIPTION)];
  }
}

const codeList = (items: string[], max: number, limit: number): string => {
  const listed = items.slice(0, limit).map((item) => code(item, max)).join(", ");
  return items.length > limit ? `${listed} (+${items.length - limit} more)` : listed;
};

/**
 * The pull request's description: what changes, the entry, why (when the person gave a reason), who reviews and what was
 * checked. Every registry or entry value is sanitized and in a code span. The person's own reason is sanitized and
 * capped but may mention people, because the person wrote it.
 */
export function pullBody(prepared: Pick<Prepared, "change" | "plan" | "files" | "ownership">, reason?: string): string {
  const body = pullBodyText(prepared, reason);
  return body.length <= MAX_BODY ? body : `${body.slice(0, MAX_BODY).trimEnd()}\n\n(cut short: the description was too long for GitHub. The pull request's Files tab holds the whole change.)`;
}

function pullBodyText(prepared: Pick<Prepared, "change" | "plan" | "files" | "ownership">, reason?: string): string {
  const why = reason === undefined ? "" : sanitizeRegistryText(reason, MAX_REASON);
  const { ownership } = prepared;
  const review = ownership.ownsAll
    ? ["- The person opening this owns every file it touches."]
    : [
        ...(ownership.reviewers.length > 0 ? [`- Reviewers: ${codeList(ownership.reviewers, MAX_NAME, MAX_OWNERS_LISTED)}`] : []),
        ...(ownership.unconfirmed.length > 0 ? [`- Ownership could not be confirmed for: ${codeList(ownership.unconfirmed, MAX_NAME, MAX_OWNERS_LISTED)}`] : []),
      ];
  return [
    "## What changes",
    "",
    ...prepared.plan.summary.slice(0, MAX_SUMMARY_LISTED).map((line) => `- ${code(line, MAX_LINE)}`),
    ...(prepared.plan.summary.length > MAX_SUMMARY_LISTED ? [`- ${prepared.plan.summary.length - MAX_SUMMARY_LISTED} more changes in the files below`] : []),
    "",
    "## Entry",
    "",
    ...entryLines(prepared.change),
    ...(why !== "" ? ["", "## Why", "", why] : []),
    "",
    "## Review",
    "",
    `- Files (${prepared.files.length}): ${codeList(prepared.files, MAX_LINE, MAX_FILES_LISTED)}`,
    ...review,
    "",
    "## Checked",
    "",
    "- The registry's own `npm run validate` passed.",
    "- The site pages were regenerated with `npm run site` and are part of this change.",
  ].join("\n");
}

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
  const committed = await commitChange(o, dir, branch, { title: plan.title, body: bodyOf(plan) }, plan.writes.map((write) => write.path));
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
 * Pushes the prepared branch and opens the pull request against `main`, with `pullBody` as its description and the
 * person's `reason` in it when they gave one. Always frees the lock. When only the pull request fails, the text says
 * the branch was pushed and names it.
 */
export async function openChange(prepared: Prepared, o: ProposeEnv, reason?: string): Promise<{ ok: true; number: number; url: string } | ProposeFailure> {
  try {
    const token = await borrowGitHubToken(o.env, o.run);
    if (token === undefined) return fail("sign-in", NO_SIGN_IN);
    const pushed = await pushBranch(o, resolve(o.files.source), prepared.branch);
    if (!pushed.ok) return fromSource(pushed);
    const src: GitHubSource = { apiBase: o.apiBase, repo: o.registry, token, ...(o.fetch ? { fetch: o.fetch } : {}) };
    try {
      const number = await openPull(src, { title: prepared.plan.title, body: pullBody(prepared, reason), head: prepared.branch, base: "main" });
      return { ok: true, number, url: pullUrl(o.registry, number) };
    } catch (error) {
      return fail(
        "pull-request",
        `the branch ${prepared.branch} was pushed to ${sanitizeRegistryText(o.registry, 140)}, but the pull request couldn't be opened; open one from that branch by hand. Why it failed: ${fetchErrorWords(error)}`,
      );
    }
  } finally {
    prepared.release();
  }
}

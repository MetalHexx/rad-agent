import { GITHUB_API, PRODUCT } from "../product.js";
import { CODEOWNERS_PATHS } from "./codeowners.js";
import { sanitizeRegistryText } from "./text.js";

export { GITHUB_API };

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; method?: string; body?: string },
) => Promise<Response>;

export interface GitHubSource {
  apiBase: string;
  /** `owner/name`. */
  repo: string;
  token?: string;
  fetch?: FetchLike;
  /** Per request; default 10 s. */
  timeoutMs?: number;
}

export type RegistryFetchKind = "unreachable" | "access" | "not-found" | "too-large" | "bad-response";

/** A fetch from GitHub failed. `message` is for logs and tests; it never holds a token. */
export class RegistryFetchError extends Error {
  constructor(
    readonly kind: RegistryFetchKind,
    message: string,
  ) {
    super(message);
    this.name = "RegistryFetchError";
  }
}

const FETCH_WORDS: Record<RegistryFetchKind, string> = {
  unreachable: "couldn't reach GitHub",
  access: "GitHub didn't accept your sign-in: set GH_TOKEN or run gh auth login",
  "not-found": "not found, or no access to it",
  "too-large": "GitHub answered with an error",
  "bad-response": "GitHub answered with an error",
};

/** Fixed words for a failed GitHub call: an error's own message is for logs, never for the person or the agent. */
export const fetchErrorWords = (error: unknown): string => FETCH_WORDS[error instanceof RegistryFetchError ? error.kind : "bad-response"];

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BYTES = 10 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}$/;

function repoPath(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}

function headers(accept: string, token: string | undefined): Record<string, string> {
  return {
    Accept: accept,
    "User-Agent": PRODUCT.command,
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function readBounded(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new RegistryFetchError("too-large", "the response is larger than 10 MB");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new RegistryFetchError("too-large", "the response is larger than 10 MB");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new RegistryFetchError("too-large", "the response is larger than 10 MB");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface RequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  accept: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Retry a 401 once without the token (reads of a public repo only). */
  anonymousRetry: boolean;
  /** Statuses returned to the caller instead of mapped to an error. */
  passStatuses?: readonly number[];
}

/**
 * One request. The token goes only to the real GitHub API. With `anonymousRetry`, a 401 to a request that carried a
 * token is retried once without it, because GitHub refuses a stale token even for a public repo; only the retry's
 * answer is mapped.
 */
async function request(src: GitHubSource, o: RequestOptions): Promise<{ status: number; text: string }> {
  const doFetch: FetchLike = src.fetch ?? ((url, init) => fetch(url, init));
  const url = `${src.apiBase}${o.path}`;
  const timeoutMs = src.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sendToken = src.token !== undefined && src.token !== "" && src.apiBase === GITHUB_API;
  const hasBody = o.body !== undefined;
  const send = (token: string | undefined): Promise<Response> => {
    const base = headers(o.accept, token);
    return doFetch(url, {
      headers: hasBody ? { ...base, "Content-Type": "application/json" } : base,
      signal: AbortSignal.timeout(timeoutMs),
      ...(o.method !== "GET" ? { method: o.method } : {}),
      ...(hasBody ? { body: JSON.stringify(o.body) } : {}),
    });
  };

  try {
    let response = await send(sendToken ? src.token : undefined);
    if (response.status === 401 && sendToken && o.anonymousRetry) {
      await response.body?.cancel().catch(() => {});
      response = await send(undefined);
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("access", `GitHub answered HTTP ${response.status}`);
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("not-found", "GitHub answered HTTP 404");
    }
    if (!response.ok && !o.passStatuses?.includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("bad-response", `GitHub answered HTTP ${response.status}`);
    }
    return { status: response.status, text: await readBounded(response) };
  } catch (error) {
    if (error instanceof RegistryFetchError) throw error;
    throw new RegistryFetchError("unreachable", `could not reach GitHub: ${error instanceof Error ? error.name : "failed"}`);
  }
}

const JSON_ACCEPT = "application/vnd.github+json";

async function get(src: GitHubSource, path: string, accept: string): Promise<string> {
  return (await request(src, { method: "GET", path, accept, anonymousRetry: true })).text;
}

/** A call that needs a sign-in: never anonymous, and a 401 is never retried without the token. */
function authed(src: GitHubSource, o: Omit<RequestOptions, "anonymousRetry" | "accept"> & { accept?: string }): Promise<{ status: number; text: string }> {
  if (typeof src.token !== "string" || src.token === "") throw new RegistryFetchError("access", "a GitHub sign-in is needed");
  return request(src, { accept: JSON_ACCEPT, ...o, anonymousRetry: false });
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isNumber = (value: unknown): value is number => isCount(value) && value >= 1;

const badResponse = (what: string): RegistryFetchError => new RegistryFetchError("bad-response", `${what} is not in the expected shape`);

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badResponse(what);
  }
}

async function getJson(src: GitHubSource, path: string, what: string): Promise<unknown> {
  return parseJson((await authed(src, { method: "GET", path })).text, what);
}

/** The commit `published` points at: a 40-hex sha. */
export async function fetchPublishedCommit(src: GitHubSource): Promise<string> {
  const text = (await get(src, `/repos/${repoPath(src.repo)}/commits/published`, "application/vnd.github.sha")).trim();
  if (!COMMIT.test(text)) throw new RegistryFetchError("bad-response", "the published commit is not a sha");
  return text;
}

/** The text of `registry.json` at `commit`. */
export function fetchRegistryText(src: GitHubSource, commit: string): Promise<string> {
  return get(src, `/repos/${repoPath(src.repo)}/contents/registry.json?ref=${encodeURIComponent(commit)}`, "application/vnd.github.raw+json");
}

// ---- calls that need a sign-in: the token is required, sent only to GITHUB_API, never retried anonymously ----

export type MergeMethod = "merge" | "squash" | "rebase";

export interface RepoAccess {
  push: boolean;
  /** In GitHub's own default order; empty when the repo does not say. */
  mergeMethods: MergeMethod[];
}

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const TEAM = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100})$/;
const MAX_CHECK_NAME = 60;
const MAX_FAILED_NAMES = 5;
const MAX_FILE_PAGES = 3;
const FILES_PER_PAGE = 100;
const MAX_MESSAGE = 160;
const FAILING = new Set(["failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure"]);
const PASSING = new Set(["success", "neutral", "skipped"]);

const repoApi = (src: GitHubSource): string => `/repos/${repoPath(src.repo)}`;

/** Whether the signed-in person can push to the repo, and the merge methods it allows. */
export async function fetchRepoAccess(src: GitHubSource): Promise<RepoAccess> {
  const body = await getJson(src, repoApi(src), "the repo");
  if (!isRecord(body)) throw badResponse("the repo");
  const push = isRecord(body.permissions) && body.permissions.push === true;
  const mergeMethods: MergeMethod[] = [];
  if (body.allow_merge_commit === true) mergeMethods.push("merge");
  if (body.allow_squash_merge === true) mergeMethods.push("squash");
  if (body.allow_rebase_merge === true) mergeMethods.push("rebase");
  return { push, mergeMethods };
}

/** The login of the signed-in person. */
export async function fetchLogin(src: GitHubSource): Promise<string> {
  const body = await getJson(src, "/user", "the user");
  if (!isRecord(body) || typeof body.login !== "string" || !LOGIN.test(body.login)) throw badResponse("the user");
  return body.login;
}

/** `member` only for an active membership; a pending one, a 404 or a team name we cannot use is `unconfirmed`. */
export async function fetchTeamMembership(src: GitHubSource, team: string, login: string): Promise<"member" | "unconfirmed"> {
  const match = TEAM.exec(team);
  if (!match) return "unconfirmed";
  const path = `/orgs/${encodeURIComponent(match[1]!)}/teams/${encodeURIComponent(match[2]!)}/memberships/${encodeURIComponent(login)}`;
  try {
    const body = await getJson(src, path, "the team membership");
    if (!isRecord(body) || typeof body.state !== "string") throw badResponse("the team membership");
    return body.state === "active" ? "member" : "unconfirmed";
  } catch (error) {
    if (error instanceof RegistryFetchError && error.kind === "not-found") return "unconfirmed";
    throw error;
  }
}

/** Opens a pull request and returns its number. The url is built by the caller, never taken from the response. */
export async function openPull(src: GitHubSource, pr: { title: string; body: string; head: string; base: string }): Promise<number> {
  const reply = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/pulls`,
    body: { title: pr.title, head: pr.head, base: pr.base, body: pr.body },
  });
  const body = parseJson(reply.text, "the new pull request");
  if (!isRecord(body) || !isNumber(body.number)) throw badResponse("the new pull request");
  return body.number;
}

export interface PullState {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  /** The branch the pull request merges into. */
  base: string;
  /** The branch the pull request comes from, when GitHub says. */
  headRef?: string;
  /** Whether that branch is in the registry repo itself and not a fork. Absent when GitHub does not say. */
  sameRepo?: boolean;
}

export async function fetchPull(src: GitHubSource, number: number): Promise<PullState> {
  const body = await getJson(src, `${repoApi(src)}/pulls/${number}`, "the pull request");
  if (!isRecord(body) || !isNumber(body.number) || (body.state !== "open" && body.state !== "closed") || typeof body.merged !== "boolean") {
    throw badResponse("the pull request");
  }
  const head = isRecord(body.head) ? body.head : undefined;
  const baseSide = isRecord(body.base) ? body.base : undefined;
  const sha = head?.sha;
  const base = baseSide?.ref;
  if (typeof sha !== "string" || !COMMIT.test(sha) || typeof base !== "string" || base === "") throw badResponse("the pull request");
  const headRepo = isRecord(head?.repo) ? head.repo.id : undefined;
  const baseRepo = isRecord(baseSide?.repo) ? baseSide.repo.id : undefined;
  return {
    number: body.number,
    state: body.state,
    merged: body.merged,
    headSha: sha,
    base,
    ...(typeof head?.ref === "string" && head.ref !== "" ? { headRef: head.ref } : {}),
    ...(isCount(headRepo) && isCount(baseRepo) ? { sameRepo: headRepo === baseRepo } : {}),
  };
}

/**
 * Deletes the branch `branch` of the repo. 204 is done; GitHub's 422 comes back as a value with its sanitized message
 * (what it says is the caller's to read: "Reference does not exist" is a branch that is already gone), and any other
 * refusal throws, a 401 or 403 as `access`. An empty, `.` or `..` segment is refused before any request, because a URL
 * would normalise it into another path.
 */
export async function deleteBranch(src: GitHubSource, branch: string): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const segments = branch.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw new RegistryFetchError("bad-response", "that isn't a branch name");
  const ref = segments.map(encodeURIComponent).join("/");
  const reply = await authed(src, { method: "DELETE", path: `${repoApi(src)}/git/refs/heads/${ref}`, passStatuses: [422] });
  if (reply.status < 300) return { ok: true };
  return { ok: false, status: reply.status, message: messageOf(reply.text) };
}

/** The paths a pull request touches, renames counting both names. Refuses a list it cannot read whole (300 files or more). */
export async function fetchPullFiles(src: GitHubSource, number: number): Promise<string[]> {
  const files = new Set<string>();
  for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
    const body = await getJson(src, `${repoApi(src)}/pulls/${number}/files?per_page=${FILES_PER_PAGE}&page=${page}`, "the file list");
    if (!Array.isArray(body)) throw badResponse("the file list");
    for (const item of body) {
      if (!isRecord(item) || typeof item.filename !== "string") throw badResponse("the file list");
      files.add(item.filename);
      if (typeof item.previous_filename === "string") files.add(item.previous_filename);
    }
    if (body.length < FILES_PER_PAGE) return [...files];
  }
  throw new RegistryFetchError("too-large", `the pull request has ${MAX_FILE_PAGES * FILES_PER_PAGE} files or more, more than can be checked`);
}

export type ChecksState = { kind: "passed"; total: number } | { kind: "pending"; total: number } | { kind: "failed"; failed: string[] };

/** The check runs at `sha`, summarised. No runs, or more runs than the first page shows, is not `passed`. */
export async function fetchChecks(src: GitHubSource, sha: string): Promise<ChecksState> {
  const body = await getJson(src, `${repoApi(src)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`, "the check runs");
  if (!isRecord(body) || !Array.isArray(body.check_runs)) throw badResponse("the check runs");
  const runs: { name: string; status: string; conclusion: string | null }[] = [];
  for (const run of body.check_runs) {
    if (
      !isRecord(run) ||
      typeof run.name !== "string" ||
      typeof run.status !== "string" ||
      (run.conclusion !== null && run.conclusion !== undefined && typeof run.conclusion !== "string")
    ) {
      throw badResponse("the check runs");
    }
    runs.push({ name: run.name, status: run.status, conclusion: run.conclusion ?? null });
  }
  const failed = runs
    .filter((run) => run.status === "completed" && run.conclusion !== null && FAILING.has(run.conclusion))
    .slice(0, MAX_FAILED_NAMES)
    .map((run) => sanitizeRegistryText(run.name, MAX_CHECK_NAME));
  if (failed.length > 0) return { kind: "failed", failed };
  const total = isCount(body.total_count) ? Math.max(body.total_count, runs.length) : runs.length;
  const allPassed = runs.length === total && runs.every((run) => run.status === "completed" && run.conclusion !== null && PASSING.has(run.conclusion));
  return { kind: runs.length > 0 && allPassed ? "passed" : "pending", total };
}

/** The repo's CODEOWNERS text at `ref`, from the first of GitHub's three locations that has one. */
export async function fetchCodeowners(src: GitHubSource, ref: string): Promise<string | undefined> {
  for (const location of CODEOWNERS_PATHS) {
    const path = `${repoApi(src)}/contents/${location.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`;
    try {
      return (await authed(src, { method: "GET", path, accept: "application/vnd.github.raw+json" })).text;
    } catch (error) {
      if (!(error instanceof RegistryFetchError && error.kind === "not-found")) throw error;
    }
  }
  return undefined;
}

/**
 * Merges a pull request only if its head is still `sha`; GitHub refuses with 409 when the branch has moved. GitHub's
 * refusals (405, 409, 422) come back as a value; anything else unexpected throws.
 */
export async function mergePull(
  src: GitHubSource,
  number: number,
  method: MergeMethod,
  sha: string,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const reply = await authed(src, {
    method: "PUT",
    path: `${repoApi(src)}/pulls/${number}/merge`,
    body: { merge_method: method, sha },
    passStatuses: [405, 409, 422],
  });
  if (reply.status < 300) return { ok: true };
  return { ok: false, status: reply.status, message: messageOf(reply.text) };
}

/** The `message` of a GitHub refusal, sanitized and capped; empty when the body has none. A refusal without one still carries its status. */
function messageOf(text: string): string {
  try {
    const body: unknown = JSON.parse(text);
    if (isRecord(body) && typeof body.message === "string") return sanitizeRegistryText(body.message, MAX_MESSAGE);
  } catch {
    // Not JSON.
  }
  return "";
}

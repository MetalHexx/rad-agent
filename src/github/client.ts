import { GITHUB_API, PRODUCT } from "../product.js";
import { sanitizeText } from "./text.js";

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

export type GitHubErrorKind = "unreachable" | "access" | "not-found" | "too-large" | "bad-response";

/** A call to GitHub failed. `message` is for logs and tests; it never holds a token. */
export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/** Runs a step whose failure must not undo what came before it: a failure of GitHub's is left alone, any other thrown on. */
export async function bestEffort(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
  }
}

const FETCH_WORDS: Record<GitHubErrorKind, string> = {
  unreachable: "couldn't reach GitHub",
  access: "GitHub didn't accept your sign-in. Run \"gh auth login\" in a terminal, then try again",
  "not-found": "not found, or no access to it",
  "too-large": "GitHub answered with an error",
  "bad-response": "GitHub answered with an error",
};

/** Fixed words for a failed GitHub call: an error's own message is for logs, never for the person or the agent. */
export const fetchErrorWords = (error: unknown): string => FETCH_WORDS[error instanceof GitHubError ? error.kind : "bad-response"];

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_MESSAGE = 160;
const JSON_ACCEPT = "application/vnd.github+json";

export const COMMIT = /^[0-9a-f]{40}$/;

/** `owner/name` with each part encoded for a URL path. */
export function repoPath(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}

/** The `/repos/owner/name` prefix of every repo call. */
export const repoApi = (src: GitHubSource): string => `/repos/${repoPath(src.repo)}`;

/** A path or branch name with each segment encoded; an empty, `.` or `..` segment is refused, because a URL would normalise it into another path. */
export function encodeSegments(name: string): string {
  const segments = name.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw new GitHubError("bad-response", "that isn't a valid name");
  return segments.map(encodeURIComponent).join("/");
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
    throw new GitHubError("too-large", "the response is larger than 10 MB");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new GitHubError("too-large", "the response is larger than 10 MB");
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
      throw new GitHubError("too-large", "the response is larger than 10 MB");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface RequestOptions {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  accept: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Retry a 401 once without the token (reads of a public repo only). */
  anonymousRetry: boolean;
  /** Statuses returned to the caller instead of mapped to an error, 401, 403 and 404 included. */
  passStatuses?: readonly number[];
}

/**
 * One request. The token goes only to the real GitHub API. With `anonymousRetry`, a 401 to a request that carried a
 * token is retried once without it, because GitHub refuses a stale token even for a public repo; only the retry's
 * answer is mapped. A status in `passStatuses` is returned as is, before 401, 403 and 404 are turned into errors.
 */
export async function request(src: GitHubSource, o: RequestOptions): Promise<{ status: number; text: string }> {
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
    if (!o.passStatuses?.includes(response.status)) {
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        throw new GitHubError("access", `GitHub answered HTTP ${response.status}`);
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        throw new GitHubError("not-found", "GitHub answered HTTP 404");
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new GitHubError("bad-response", `GitHub answered HTTP ${response.status}`);
      }
    }
    return { status: response.status, text: await readBounded(response) };
  } catch (error) {
    if (error instanceof GitHubError) throw error;
    throw new GitHubError("unreachable", `could not reach GitHub: ${error instanceof Error ? error.name : "failed"}`);
  }
}

/** An anonymous-capable read that retries a stale token once without it. */
export async function get(src: GitHubSource, path: string, accept: string): Promise<string> {
  return (await request(src, { method: "GET", path, accept, anonymousRetry: true })).text;
}

/** A call that needs a sign-in: never anonymous, and a 401 is never retried without the token. */
export function authed(src: GitHubSource, o: Omit<RequestOptions, "anonymousRetry" | "accept"> & { accept?: string }): Promise<{ status: number; text: string }> {
  if (typeof src.token !== "string" || src.token === "") throw new GitHubError("access", "a GitHub sign-in is needed");
  return request(src, { accept: JSON_ACCEPT, ...o, anonymousRetry: false });
}

export type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
export const isNumber = (value: unknown): value is number => isCount(value) && value >= 1;

export const badResponse = (what: string): GitHubError => new GitHubError("bad-response", `${what} is not in the expected shape`);

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badResponse(what);
  }
}

/** A signed-in GET, parsed. */
export async function getJson(src: GitHubSource, path: string, what: string): Promise<unknown> {
  return parseJson((await authed(src, { method: "GET", path })).text, what);
}

/** The `message` of a GitHub refusal, sanitized and capped; empty when the body has none. A refusal without one still carries its status. */
export function messageOf(text: string): string {
  try {
    const body: unknown = JSON.parse(text);
    if (isRecord(body) && typeof body.message === "string") return sanitizeText(body.message, MAX_MESSAGE);
  } catch {
    // Not JSON.
  }
  return "";
}

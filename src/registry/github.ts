import { PRODUCT } from "../product.js";

export const GITHUB_API = "https://api.github.com";

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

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

/**
 * One GET. The token goes only to the real GitHub API. A 401 to a request that carried a token is retried once
 * without it, because GitHub refuses a stale token even for a public repo; only the retry's answer is mapped.
 */
async function get(src: GitHubSource, path: string, accept: string): Promise<string> {
  const doFetch: FetchLike = src.fetch ?? ((url, init) => fetch(url, init));
  const url = `${src.apiBase}${path}`;
  const timeoutMs = src.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sendToken = src.token !== undefined && src.token !== "" && src.apiBase === GITHUB_API;

  try {
    let response = await doFetch(url, { headers: headers(accept, sendToken ? src.token : undefined), signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 401 && sendToken) {
      await response.body?.cancel().catch(() => {});
      response = await doFetch(url, { headers: headers(accept, undefined), signal: AbortSignal.timeout(timeoutMs) });
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("access", `GitHub answered HTTP ${response.status}`);
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("not-found", "GitHub answered HTTP 404");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new RegistryFetchError("bad-response", `GitHub answered HTTP ${response.status}`);
    }
    return await readBounded(response);
  } catch (error) {
    if (error instanceof RegistryFetchError) throw error;
    throw new RegistryFetchError("unreachable", `could not reach GitHub: ${error instanceof Error ? error.name : "failed"}`);
  }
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

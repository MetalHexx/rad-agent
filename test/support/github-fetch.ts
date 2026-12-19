import { GITHUB_API, GitHubError, type FetchLike, type GitHubSource } from "../../src/github/client.js";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const SHA2 = "fedcba9876543210fedcba9876543210fedcba98";

export interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A `fetch` that records every request and answers with `respond`. */
export function recorder(respond: (call: Call, n: number) => Response): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    return respond(call, calls.length);
  };
  return { fetch, calls };
}

export const text = (body: string, status = 200): Response => new Response(body, { status });
export const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

/** A source for the real GitHub API with a token, over the given `fetch`. */
export const real = (fetch: FetchLike): GitHubSource => ({ apiBase: GITHUB_API, repo: "Acme/registry", token: "secret", fetch });

/** The kind of GitHub error a promise ends in, or `none`. */
export async function kindOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GitHubError) return error.kind;
    throw error;
  }
  return "none";
}

/** What `sanitizeText` leaves: no control or format characters, angle brackets or double quotes. */
export const INERT = /^[^\p{Cc}\p{Cf}<>"]*$/u;

export const bodyOf = (call: Call): unknown => JSON.parse(call.body!);

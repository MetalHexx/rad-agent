import { describe, expect, it } from "vitest";
import { GITHUB_API, RegistryFetchError, fetchPublishedCommit, fetchRegistryText, type FetchLike } from "../../../src/registry/github.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

interface Seen {
  url: string;
  headers: Record<string, string>;
}

function fakeFetch(respond: (seen: Seen, n: number) => Response | Promise<Response>): { fetch: FetchLike; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (url, init) => {
    const entry = { url, headers: init.headers };
    seen.push(entry);
    return respond(entry, seen.length);
  };
  return { fetch, seen };
}

const text = (body: string, status = 200): Response => new Response(body, { status });

async function kindOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RegistryFetchError) return error.kind;
    throw error;
  }
  return "none";
}

describe("requests", () => {
  it("asks for the published commit and the file at that commit with the right headers", async () => {
    const { fetch, seen } = fakeFetch((entry) => text(entry.url.includes("/commits/") ? `${SHA}\n` : "{}"));
    const src = { apiBase: "http://127.0.0.1:1", repo: "Acme/registry", fetch };
    expect(await fetchPublishedCommit(src)).toBe(SHA);
    expect(await fetchRegistryText(src, SHA)).toBe("{}");
    expect(seen[0]!.url).toBe("http://127.0.0.1:1/repos/Acme/registry/commits/published");
    expect(seen[0]!.headers.Accept).toBe("application/vnd.github.sha");
    expect(seen[1]!.url).toBe(`http://127.0.0.1:1/repos/Acme/registry/contents/registry.json?ref=${SHA}`);
    expect(seen[1]!.headers.Accept).toBe("application/vnd.github.raw+json");
    for (const entry of seen) {
      expect(entry.headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
      expect(entry.headers["User-Agent"]).toBeTruthy();
    }
  });

  it("sends the token only to the real GitHub API", async () => {
    const real = fakeFetch(() => text(SHA));
    await fetchPublishedCommit({ apiBase: GITHUB_API, repo: "a/b", token: "secret", fetch: real.fetch });
    expect(real.seen[0]!.headers.Authorization).toBe("Bearer secret");

    const other = fakeFetch(() => text(SHA));
    await fetchPublishedCommit({ apiBase: "http://127.0.0.1:9", repo: "a/b", token: "secret", fetch: other.fetch });
    expect(other.seen[0]!.headers).not.toHaveProperty("Authorization");
  });
});

describe("a stale token", () => {
  it("is retried once without the token, so a public registry still works", async () => {
    const { fetch, seen } = fakeFetch((entry) => (entry.headers.Authorization ? text("bad credentials", 401) : text(SHA)));
    expect(await fetchPublishedCommit({ apiBase: GITHUB_API, repo: "a/b", token: "stale", fetch })).toBe(SHA);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.headers).not.toHaveProperty("Authorization");
  });

  it("still maps to access when the anonymous retry is refused too", async () => {
    const { fetch, seen } = fakeFetch(() => text("no", 401));
    expect(await kindOf(fetchPublishedCommit({ apiBase: GITHUB_API, repo: "a/b", token: "stale", fetch }))).toBe("access");
    expect(seen).toHaveLength(2);
  });

  it("does not retry an anonymous 401", async () => {
    const { fetch, seen } = fakeFetch(() => text("no", 401));
    expect(await kindOf(fetchPublishedCommit({ apiBase: GITHUB_API, repo: "a/b", fetch }))).toBe("access");
    expect(seen).toHaveLength(1);
  });
});

describe("failures", () => {
  const src = (fetch: FetchLike) => ({ apiBase: "http://127.0.0.1:1", repo: "a/b", fetch });

  it.each([
    [401, "access"],
    [403, "access"],
    [404, "not-found"],
    [500, "bad-response"],
    [429, "bad-response"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    expect(await kindOf(fetchPublishedCommit(src(fakeFetch(() => text("x", status)).fetch)))).toBe(kind);
  });

  it("maps a commit that is not 40 hex to bad-response", async () => {
    expect(await kindOf(fetchPublishedCommit(src(fakeFetch(() => text("abc123")).fetch)))).toBe("bad-response");
  });

  it("maps a thrown fetch to unreachable", async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await kindOf(fetchPublishedCommit(src(fetch)))).toBe("unreachable");
  });

  it("maps a timeout to unreachable", async () => {
    const hang: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(await kindOf(fetchRegistryText({ ...src(hang), timeoutMs: 50 }, SHA))).toBe("unreachable");
  });

  it("maps a body over 10 MB to too-large, by header or by size", async () => {
    const big = "x".repeat(10 * 1024 * 1024 + 1);
    expect(await kindOf(fetchRegistryText(src(fakeFetch(() => text(big)).fetch), SHA))).toBe("too-large");
    const declared = new Response("{}", { headers: { "content-length": String(20 * 1024 * 1024) } });
    expect(await kindOf(fetchRegistryText(src(fakeFetch(() => declared).fetch), SHA))).toBe("too-large");
  });

  it("never puts the token in an error message", async () => {
    const { fetch } = fakeFetch(() => text("no", 403));
    try {
      await fetchPublishedCommit({ apiBase: GITHUB_API, repo: "a/b", token: "topsecret", fetch });
    } catch (error) {
      expect((error as Error).message).not.toContain("topsecret");
    }
  });
});

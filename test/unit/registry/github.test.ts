import { describe, expect, it } from "vitest";
import { GITHUB_API, type FetchLike, type GitHubSource } from "../../../src/github/client.js";
import { fetchChecks, fetchCodeowners, fetchPublishedCommit, fetchRegistryText } from "../../../src/registry/github.js";
import { HOSTILE } from "../../support/registry-fixtures.js";
import { INERT, SHA, json, kindOf, real, recorder, text } from "../../support/github-fetch.js";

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

describe("sign-in calls: the token rule", () => {
  const calls: [string, (src: GitHubSource) => Promise<unknown>][] = [
    ["fetchChecks", (src) => fetchChecks(src, SHA)],
    ["fetchCodeowners", (src) => fetchCodeowners(src, "main")],
  ];

  it.each(calls)("%s needs a token and sends no request without one", async (_name, call) => {
    const { fetch, calls: seen } = recorder(() => json({}));
    for (const token of [undefined, ""]) {
      const src: GitHubSource = { apiBase: GITHUB_API, repo: "a/b", fetch, ...(token === undefined ? {} : { token }) };
      expect(await kindOf(call(src))).toBe("access");
    }
    expect(seen).toHaveLength(0);
  });

  it.each(calls)("%s sends the token to GITHUB_API only and never retries a 401 anonymously", async (_name, call) => {
    const other = recorder(() => json({}));
    await call({ apiBase: "http://127.0.0.1:9", repo: "a/b", token: "secret", fetch: other.fetch }).catch(() => {});
    expect(other.calls.length).toBeGreaterThan(0);
    for (const seen of other.calls) expect(seen.headers).not.toHaveProperty("Authorization");

    const refused = recorder(() => text("no", 401));
    expect(await kindOf(call(real(refused.fetch)))).toBe("access");
    expect(refused.calls).toHaveLength(1);
  });
});

describe("fetchChecks", () => {
  const checks = (check_runs: unknown[], total_count = check_runs.length) => recorder(() => json({ total_count, check_runs }));
  const run = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion });

  it("passes when every run completed with success, neutral or skipped", async () => {
    const { fetch, calls: seen } = checks([run("a", "completed", "success"), run("b", "completed", "neutral"), run("c", "completed", "skipped")]);
    expect(await fetchChecks(real(fetch), SHA)).toEqual({ kind: "passed", total: 3 });
    expect(seen[0]!.url).toContain(`/commits/${SHA}/check-runs`);
  });

  it("is pending with no runs, an unfinished run, or runs it could not all see", async () => {
    expect(await fetchChecks(real(checks([]).fetch), SHA)).toEqual({ kind: "pending", total: 0 });
    expect(await fetchChecks(real(checks([run("a", "completed", "success"), run("b", "in_progress", null)]).fetch), SHA)).toEqual({
      kind: "pending",
      total: 2,
    });
    expect(await fetchChecks(real(checks([run("a", "completed", "success")], 150).fetch), SHA)).toEqual({ kind: "pending", total: 150 });
  });

  it("fails on any failing conclusion, even with runs still pending", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure"]) {
      const result = await fetchChecks(real(checks([run("lint", "completed", conclusion), run("slow", "queued", null)]).fetch), SHA);
      expect(result).toEqual({ kind: "failed", failed: ["lint"] });
    }
  });

  it("names at most five failures, each a single inert line", async () => {
    const runs = Array.from({ length: 8 }, () => run(HOSTILE, "completed", "failure"));
    const result = await fetchChecks(real(checks(runs).fetch), SHA);
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.failed).toHaveLength(5);
    for (const name of result.failed) expect(name).toMatch(INERT);
  });

  it("rejects a malformed body", async () => {
    expect(await kindOf(fetchChecks(real(recorder(() => json({})).fetch), SHA))).toBe("bad-response");
    expect(await kindOf(fetchChecks(real(checks([{ name: 1 }]).fetch), SHA))).toBe("bad-response");
  });
});

describe("fetchCodeowners", () => {
  it("tries the three locations in order and takes the first that exists", async () => {
    const { fetch, calls: seen } = recorder((call) => (call.url.includes("/contents/CODEOWNERS?") ? text("* @ann\n") : text("", 404)));
    expect(await fetchCodeowners(real(fetch), "main")).toBe("* @ann\n");
    expect(seen.map((call) => call.url.split("/contents/")[1])).toEqual([".github/CODEOWNERS?ref=main", "CODEOWNERS?ref=main"]);
    expect(seen[0]!.headers.Accept).toBe("application/vnd.github.raw+json");
  });

  it("is undefined when none exists, and does not skip past a refusal", async () => {
    const none = recorder(() => text("", 404));
    expect(await fetchCodeowners(real(none.fetch), "main")).toBeUndefined();
    expect(none.calls).toHaveLength(3);
    const refused = recorder(() => text("", 403));
    expect(await kindOf(fetchCodeowners(real(refused.fetch), "main"))).toBe("access");
    expect(refused.calls).toHaveLength(1);
  });
});

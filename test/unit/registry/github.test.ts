import { describe, expect, it } from "vitest";
import {
  GITHUB_API,
  RegistryFetchError,
  deleteBranch,
  fetchChecks,
  fetchCodeowners,
  fetchLogin,
  fetchPublishedCommit,
  fetchPull,
  fetchPullFiles,
  fetchRegistryText,
  fetchRepoAccess,
  fetchTeamMembership,
  mergePull,
  openPull,
  type FetchLike,
  type GitHubSource,
} from "../../../src/registry/github.js";
import { HOSTILE } from "../../support/registry-fixtures.js";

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

interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
}

function recorder(respond: (call: Call, n: number) => Response): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    return respond(call, calls.length);
  };
  return { fetch, calls };
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
const real = (fetch: FetchLike): GitHubSource => ({ apiBase: GITHUB_API, repo: "Acme/registry", token: "secret", fetch });
const INERT = /^[^\p{Cc}\p{Cf}<>"]*$/u;

describe("sign-in calls: the token rule", () => {
  const calls: [string, (src: GitHubSource) => Promise<unknown>][] = [
    ["fetchRepoAccess", (src) => fetchRepoAccess(src)],
    ["fetchLogin", (src) => fetchLogin(src)],
    ["fetchTeamMembership", (src) => fetchTeamMembership(src, "acme/core", "ann")],
    ["openPull", (src) => openPull(src, { title: "t", body: "b", head: "h", base: "main" })],
    ["fetchPull", (src) => fetchPull(src, 3)],
    ["fetchPullFiles", (src) => fetchPullFiles(src, 3)],
    ["fetchChecks", (src) => fetchChecks(src, SHA)],
    ["fetchCodeowners", (src) => fetchCodeowners(src, "main")],
    ["mergePull", (src) => mergePull(src, 3, "merge", SHA)],
    ["deleteBranch", (src) => deleteBranch(src, "rad-agent/add-x-20261212-080000")],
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
    const ok = recorder(() => json({}));
    await call(real(ok.fetch)).catch(() => {});
    expect(ok.calls[0]!.headers.Authorization).toBe("Bearer secret");
    expect(ok.calls[0]!.headers.Accept).toMatch(/^application\/vnd\.github[.+]/);

    const other = recorder(() => json({}));
    await call({ apiBase: "http://127.0.0.1:9", repo: "a/b", token: "secret", fetch: other.fetch }).catch(() => {});
    expect(other.calls.length).toBeGreaterThan(0);
    for (const seen of other.calls) expect(seen.headers).not.toHaveProperty("Authorization");

    const refused = recorder(() => text("no", 401));
    expect(await kindOf(call(real(refused.fetch)))).toBe("access");
    expect(refused.calls).toHaveLength(1);
  });

  it.each(calls.filter(([name]) => name !== "fetchTeamMembership" && name !== "fetchCodeowners"))(
    "%s maps 403 to access and 404 to not-found",
    async (_name, call) => {
      expect(await kindOf(call(real(recorder(() => text("x", 403)).fetch)))).toBe("access");
      expect(await kindOf(call(real(recorder(() => text("x", 404)).fetch)))).toBe("not-found");
    },
  );
});

describe("fetchRepoAccess", () => {
  it("reads push and the merge methods in GitHub's order", async () => {
    const { fetch, calls: seen } = recorder(() =>
      json({ permissions: { push: true }, allow_rebase_merge: true, allow_squash_merge: true, allow_merge_commit: false }),
    );
    expect(await fetchRepoAccess(real(fetch))).toEqual({ push: true, mergeMethods: ["squash", "rebase"] });
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry`);
  });

  it("gives no push and no methods when the fields are absent", async () => {
    expect(await fetchRepoAccess(real(recorder(() => json({})).fetch))).toEqual({ push: false, mergeMethods: [] });
  });

  it("rejects a body that is not an object", async () => {
    expect(await kindOf(fetchRepoAccess(real(recorder(() => json([])).fetch)))).toBe("bad-response");
    expect(await kindOf(fetchRepoAccess(real(recorder(() => text("<html>")).fetch)))).toBe("bad-response");
  });
});

describe("fetchLogin", () => {
  it("returns a valid login and rejects a malformed one", async () => {
    expect(await fetchLogin(real(recorder(() => json({ login: "ann-1" })).fetch))).toBe("ann-1");
    for (const login of ["a b", "", "x".repeat(40), 5, HOSTILE]) {
      expect(await kindOf(fetchLogin(real(recorder(() => json({ login })).fetch)))).toBe("bad-response");
    }
  });
});

describe("fetchTeamMembership", () => {
  it("is a member only when the membership is active", async () => {
    const { fetch, calls: seen } = recorder(() => json({ state: "active" }));
    expect(await fetchTeamMembership(real(fetch), "acme/core-team", "ann")).toBe("member");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/orgs/acme/teams/core-team/memberships/ann`);
    expect(await fetchTeamMembership(real(recorder(() => json({ state: "pending" })).fetch), "acme/core", "ann")).toBe("unconfirmed");
  });

  it("treats a 404 and an unusable team name as unconfirmed, without asking for the name", async () => {
    expect(await fetchTeamMembership(real(recorder(() => text("", 404)).fetch), "acme/core", "ann")).toBe("unconfirmed");
    const { fetch, calls: seen } = recorder(() => json({ state: "active" }));
    expect(await fetchTeamMembership(real(fetch), "acme/../x/y", "ann")).toBe("unconfirmed");
    expect(seen).toHaveLength(0);
  });

  it("maps a refusal to access and a malformed body to bad-response", async () => {
    expect(await kindOf(fetchTeamMembership(real(recorder(() => text("", 403)).fetch), "acme/core", "ann"))).toBe("access");
    expect(await kindOf(fetchTeamMembership(real(recorder(() => json({ state: 1 })).fetch), "acme/core", "ann"))).toBe("bad-response");
  });
});

describe("openPull", () => {
  const pr = { title: "T", body: "B", head: "h", base: "main" };

  it("posts the pull request as JSON and returns only its number", async () => {
    const { fetch, calls: seen } = recorder(() => json({ number: 12, html_url: "https://evil.example/pull/12" }, 201));
    expect(await openPull(real(fetch), pr)).toBe(12);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls`);
    expect(seen[0]!.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(seen[0]!.body!)).toEqual({ title: "T", head: "h", base: "main", body: "B" });
  });

  it("rejects a body without a positive integer number", async () => {
    for (const number of [0, "12", 1.5, undefined]) {
      expect(await kindOf(openPull(real(recorder(() => json({ number }, 201)).fetch), pr))).toBe("bad-response");
    }
  });

  it("treats a rejected pull request (422) as a bad response", async () => {
    expect(await kindOf(openPull(real(recorder(() => json({ message: "x" }, 422)).fetch), pr))).toBe("bad-response");
  });
});

describe("fetchPull", () => {
  const body = { number: 4, state: "open", merged: false, head: { sha: SHA }, base: { ref: "main" } };

  it("reads the state, head and base", async () => {
    expect(await fetchPull(real(recorder(() => json(body)).fetch), 4)).toEqual({ number: 4, state: "open", merged: false, headSha: SHA, base: "main" });
  });

  it("also reads the head branch and whether it is in the same repo, when GitHub says", async () => {
    const same = { ...body, head: { sha: SHA, ref: "rad-agent/add-x-20261212-080000", repo: { id: 7 } }, base: { ref: "main", repo: { id: 7 } } };
    expect(await fetchPull(real(recorder(() => json(same)).fetch), 4)).toMatchObject({ headRef: "rad-agent/add-x-20261212-080000", sameRepo: true });
    const fork = { ...same, head: { ...same.head, repo: { id: 8 } } };
    expect(await fetchPull(real(recorder(() => json(fork)).fetch), 4)).toMatchObject({ headRef: "rad-agent/add-x-20261212-080000", sameRepo: false });
  });

  it("leaves the branch and repo out when GitHub does not say, including a head repo that was deleted", async () => {
    const gone = { ...body, head: { sha: SHA, ref: "rad-agent/add-x-20261212-080000", repo: null }, base: { ref: "main", repo: { id: 7 } } };
    const pull = await fetchPull(real(recorder(() => json(gone)).fetch), 4);
    expect(pull.headRef).toBe("rad-agent/add-x-20261212-080000");
    expect(pull).not.toHaveProperty("sameRepo");
    const bare = await fetchPull(real(recorder(() => json({ ...body, head: { sha: SHA, ref: "" } })).fetch), 4);
    expect(bare).not.toHaveProperty("headRef");
    expect(bare).not.toHaveProperty("sameRepo");
  });

  it.each([
    ["a state we do not know", { ...body, state: "draft" }],
    ["a head that is not a sha", { ...body, head: { sha: "abc" } }],
    ["no base", { ...body, base: {} }],
    ["no merged flag", { ...body, merged: undefined }],
  ])("rejects %s", async (_name, bad) => {
    expect(await kindOf(fetchPull(real(recorder(() => json(bad)).fetch), 4))).toBe("bad-response");
  });
});

describe("fetchPullFiles", () => {
  it("lists both names of a rename once, across pages", async () => {
    const page1 = Array.from({ length: 100 }, (_v, i) => ({ filename: `f${i}.md` }));
    const { fetch, calls: seen } = recorder((call) =>
      call.url.endsWith("page=1") ? json(page1) : json([{ filename: "new.md", previous_filename: "old.md" }, { filename: "f1.md" }]),
    );
    const files = await fetchPullFiles(real(fetch), 4);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.url).toContain("/pulls/4/files?per_page=100&page=1");
    expect(files).toHaveLength(102);
    expect(files).toEqual(expect.arrayContaining(["new.md", "old.md"]));
  });

  it("refuses a list that fills every page it may read, rather than return a partial one", async () => {
    const full = Array.from({ length: 100 }, (_v, i) => ({ filename: `f${i}` }));
    const { fetch, calls: seen } = recorder(() => json(full));
    expect(await kindOf(fetchPullFiles(real(fetch), 4))).toBe("too-large");
    expect(seen).toHaveLength(3);
  });

  it("rejects a malformed list", async () => {
    expect(await kindOf(fetchPullFiles(real(recorder(() => json({})).fetch), 4))).toBe("bad-response");
    expect(await kindOf(fetchPullFiles(real(recorder(() => json([{ name: "x" }])).fetch), 4))).toBe("bad-response");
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

describe("deleteBranch", () => {
  it("deletes the branch ref, encoding each segment, and maps 204 to ok", async () => {
    const { fetch, calls: seen } = recorder(() => new Response(null, { status: 204 }));
    expect(await deleteBranch(real(fetch), "rad-agent/add-x y-20261212-080000")).toEqual({ ok: true });
    expect(seen[0]!.method).toBe("DELETE");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/git/refs/heads/rad-agent/add-x%20y-20261212-080000`);
    expect(seen[0]!.body).toBeUndefined();
  });

  it("returns a 422 as a value with its message, which says whether the branch is already gone", async () => {
    expect(await deleteBranch(real(recorder(() => json({ message: "Reference does not exist" }, 422)).fetch), "rad-agent/x")).toEqual({
      ok: false,
      status: 422,
      message: "Reference does not exist",
    });
    const hostile = await deleteBranch(real(recorder(() => json({ message: HOSTILE }, 422)).fetch), "rad-agent/x");
    expect(hostile).toMatchObject({ ok: false, status: 422 });
    expect(!hostile.ok && hostile.message).toMatch(INERT);
    expect(await deleteBranch(real(recorder(() => text("<html>", 422)).fetch), "rad-agent/x")).toEqual({ ok: false, status: 422, message: "" });
  });

  it.each(["../../../orgs/x", "x/../../y", "x/./y", "x//y", "/x", "x/", "..", "."])("refuses %j before any request, since a URL would normalise it into another path", async (branch) => {
    const { fetch, calls: seen } = recorder(() => new Response(null, { status: 204 }));
    expect(await kindOf(deleteBranch(real(fetch), branch))).toBe("bad-response");
    expect(seen).toHaveLength(0);
  });

  it("throws for a refusal, a missing branch route and any other failure", async () => {
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 403)).fetch), "rad-agent/x"))).toBe("access");
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 404)).fetch), "rad-agent/x"))).toBe("not-found");
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 500)).fetch), "rad-agent/x"))).toBe("bad-response");
  });
});

describe("mergePull", () => {
  it("puts the method and the head it expects as JSON and maps 200 to ok", async () => {
    const { fetch, calls: seen } = recorder(() => json({ merged: true }));
    expect(await mergePull(real(fetch), 7, "squash", SHA)).toEqual({ ok: true });
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls/7/merge`);
    expect(JSON.parse(seen[0]!.body!)).toEqual({ merge_method: "squash", sha: SHA });
  });

  it.each([405, 409, 422])("returns GitHub's %i refusal with its message as one inert line", async (status) => {
    const result = await mergePull(real(recorder(() => json({ message: HOSTILE + "x".repeat(300) }, status)).fetch), 7, "merge", SHA);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(status);
    expect([...result.message].length).toBeLessThanOrEqual(160);
    expect(result.message).toMatch(INERT);
  });

  it("keeps the status when the refusal has no usable body", async () => {
    expect(await mergePull(real(recorder(() => text("<html>", 405)).fetch), 7, "merge", SHA)).toEqual({ ok: false, status: 405, message: "" });
  });

  it("throws for any other failure", async () => {
    expect(await kindOf(mergePull(real(recorder(() => text("", 500)).fetch), 7, "merge", SHA))).toBe("bad-response");
    expect(await kindOf(mergePull(real(recorder(() => text("", 403)).fetch), 7, "merge", SHA))).toBe("access");
  });
});

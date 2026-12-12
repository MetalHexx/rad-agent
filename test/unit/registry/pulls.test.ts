import { describe, expect, it } from "vitest";
import { GITHUB_API, type FetchLike } from "../../../src/registry/github.js";
import { checkPull, mergeChange, ownBranch, prepareMerge, type PullsEnv } from "../../../src/registry/pulls.js";
import type { RunCommand } from "../../../src/registry/run.js";
import { HOSTILE } from "../../support/registry-fixtures.js";
import { PRODUCT } from "../../../src/product.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TOKEN = "ghp_topsecret";
const REGISTRY = "Acme/registry";

interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
const noRun: RunCommand = async () => ({ code: null, stdout: "", stderr: "", missing: true });

type Route = (path: string, call: Call) => Response | undefined;

function setup(route: Route, over: Partial<PullsEnv> = {}): { o: PullsEnv; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    return route(new URL(url).pathname + new URL(url).search, call) ?? json({ message: "unrouted" }, 404);
  };
  return { o: { env: { GH_TOKEN: TOKEN }, registry: REGISTRY, apiBase: GITHUB_API, fetch, run: noRun, ...over }, calls };
}

const pullBody = { number: 5, state: "open", merged: false, head: { sha: SHA }, base: { ref: "trunk" } };

const happy: Route = (path) => {
  if (path === "/user") return json({ login: "ann" });
  if (path === "/repos/Acme/registry") return json({ permissions: { push: true }, allow_squash_merge: true, allow_rebase_merge: true });
  if (path === "/repos/Acme/registry/pulls/5") return json(pullBody);
  if (path.startsWith("/repos/Acme/registry/pulls/5/files")) return json([{ filename: "registry.json" }, { filename: "docs/a.md" }]);
  if (path.startsWith(`/repos/Acme/registry/commits/${SHA}/check-runs`)) return json({ total_count: 1, check_runs: [{ name: "ci", status: "completed", conclusion: "success" }] });
  if (path === "/repos/Acme/registry/contents/.github/CODEOWNERS?ref=trunk") return new Response("registry.json @ann\n/docs/ @acme/docs @bob\n");
  if (path.startsWith("/orgs/acme/teams/docs/memberships/")) return json({ state: "active" });
  return undefined;
};

describe("checkPull", () => {
  it("returns the pull request, its checks and its url built from the registry", async () => {
    const { o } = setup(happy);
    const result = await checkPull(5, o);
    expect(result).toEqual({
      ok: true,
      pull: { number: 5, state: "open", merged: false, headSha: SHA, base: "trunk" },
      checks: { kind: "passed", total: 1 },
      url: "https://github.com/Acme/registry/pull/5",
    });
  });

  it("asks for a sign-in without any request when there is no token", async () => {
    const { o, calls } = setup(happy, { env: {} });
    const result = await checkPull(5, o);
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [401, /didn.t accept your sign-in/],
    [403, /didn.t accept your sign-in/],
    [404, /not found/],
    [500, /error/],
  ])("explains HTTP %i in fixed words with no detail or token", async (status, words) => {
    const { o } = setup(() => json({ message: `${HOSTILE} ${TOKEN}` }, status));
    const result = await checkPull(5, o);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.text).toMatch(words);
    expect(result.text).not.toContain(TOKEN);
    expect(result.text).not.toContain("evil");
  });

  it("says GitHub is unreachable when the fetch throws", async () => {
    const { o } = setup(() => {
      throw new TypeError("fetch failed");
    });
    const result = await checkPull(5, o);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.text).toMatch(/reach/);
  });
});

describe("prepareMerge", () => {
  it("composes the calls: login, pull, checks at the head, files, CODEOWNERS at the base, and the method", async () => {
    const { o, calls } = setup(happy);
    const result = await prepareMerge(5, o);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.method).toBe("squash");
    expect(result.url).toBe("https://github.com/Acme/registry/pull/5");
    expect(result.checks).toEqual({ kind: "passed", total: 1 });
    expect(result.ownership.ownsAll).toBe(true);
    expect(result.ownership.files.map((f) => `${f.path}:${f.result}`)).toEqual(["registry.json:owned", "docs/a.md:owned"]);
    expect(calls.some((c) => c.url.endsWith("contents/.github/CODEOWNERS?ref=trunk"))).toBe(true);
    for (const call of calls) expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("falls back to a merge commit when the repo names no method", async () => {
    const { o } = setup((path, call) => (path === "/repos/Acme/registry" ? json({}) : happy(path, call)));
    const result = await prepareMerge(5, o);
    expect(result.ok && result.method).toBe("merge");
  });

  it("counts a failing team lookup as unconfirmed rather than failing", async () => {
    const { o } = setup((path, call) => (path.startsWith("/orgs/") ? json({}, 500) : happy(path, call)));
    const result = await prepareMerge(5, o);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ownership.ownsAll).toBe(false);
    expect(result.ownership.unconfirmed).toEqual(["@acme/docs"]);
  });

  it("treats a repo without CODEOWNERS as no-owner", async () => {
    const { o } = setup((path, call) => (path.includes("/contents/") ? json({}, 404) : happy(path, call)));
    const result = await prepareMerge(5, o);
    expect(result.ok && result.ownership.ownsAll).toBe(true);
  });

  it("fails in fixed words when any read is refused, never with a token", async () => {
    const { o } = setup((path, call) => (path === "/user" ? json({ message: TOKEN }, 403) : happy(path, call)));
    const result = await prepareMerge(5, o);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.text).not.toContain(TOKEN);
  });

  it("sends no token to a non-GitHub api base", async () => {
    const { o, calls } = setup(happy, { apiBase: "http://127.0.0.1:9" });
    await prepareMerge(5, o);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.headers).not.toHaveProperty("Authorization");
  });
});

describe("mergeChange", () => {
  it("merges with the chosen method at the head the checks were read at, and returns the url built from the registry", async () => {
    const { o, calls } = setup((path) => (path === "/repos/Acme/registry/pulls/5/merge" ? json({ merged: true }) : undefined));
    expect(await mergeChange(5, "rebase", SHA, o)).toEqual({ ok: true, url: "https://github.com/Acme/registry/pull/5" });
    expect(calls[0]!.method).toBe("PUT");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ merge_method: "rebase", sha: SHA });
  });

  it("reports GitHub's refusal when the head has moved since the checks were read", async () => {
    const { o } = setup(() => json({ message: "Head branch was modified. Review and try the merge again." }, 409));
    const result = await mergeChange(5, "merge", SHA, o);
    expect(result).toEqual({ ok: false, text: expect.stringContaining("409") });
  });

  it("turns GitHub's refusal into one inert, quoted line without a token", async () => {
    const { o } = setup(() => json({ message: `${HOSTILE} ${TOKEN}` }, 405));
    const result = await mergeChange(5, "merge", SHA, o);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.text).toContain("405");
    expect(result.text).not.toMatch(/[\p{Cc}\p{Cf}<>]/u);
    expect(result.text.split("\n")).toHaveLength(1);
  });

  it("explains an access refusal in fixed words and asks for a sign-in when there is no token", async () => {
    const refused = await mergeChange(5, "merge", SHA, setup(() => json({ message: TOKEN }, 403)).o);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.text).not.toContain(TOKEN);
    const { o, calls } = setup(() => json({}), { env: {} });
    expect((await mergeChange(5, "merge", SHA, o)).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("ownBranch", () => {
  const pull = { number: 5, state: "open" as const, merged: false, headSha: SHA, base: "main" };
  const mine = `${PRODUCT.command}/add-widget-20261212-080000`;

  it("names the branch of a pull request this tool opened from the registry repo itself", () => {
    expect(ownBranch({ ...pull, headRef: mine, sameRepo: true })).toBe(mine);
    expect(ownBranch({ ...pull, headRef: `${PRODUCT.command}/add-domain-labs-20261212-080000`, sameRepo: true })).toBe(`${PRODUCT.command}/add-domain-labs-20261212-080000`);
  });

  it.each([
    ["a fork", { headRef: mine, sameRepo: false }],
    ["no repo information", { headRef: mine }],
    ["no branch information", { sameRepo: true }],
    ["a person's own branch", { headRef: "feature/add-widget", sameRepo: true }],
    ["main", { headRef: "main", sameRepo: true }],
    ["another tool's prefix", { headRef: "other-tool/add-widget-20261212-080000", sameRepo: true }],
    ["a name with no stamp", { headRef: `${PRODUCT.command}/add-widget`, sameRepo: true }],
    ["a name with a path in it", { headRef: `${PRODUCT.command}/../main-20261212-080000`, sameRepo: true }],
    ["a name with a suffix after the stamp", { headRef: `${mine}-extra`, sameRepo: true }],
    ["a name with markup", { headRef: `${PRODUCT.command}/add-<b>-20261212-080000`, sameRepo: true }],
  ])("is undefined for %s", (_name, extra) => {
    expect(ownBranch({ ...pull, ...extra })).toBeUndefined();
  });
});

describe("mergeChange with a branch to delete", () => {
  const mine = `${PRODUCT.command}/add-widget-20261212-080000`;
  const refsPath = `/repos/Acme/registry/git/refs/heads/${mine}`;
  const mergeOk = (path: string): Response | undefined => (path === "/repos/Acme/registry/pulls/5/merge" ? json({ merged: true }) : undefined);
  const routed = (onDelete: () => Response): Route => (path, call) => (call.method === "DELETE" && path === refsPath ? onDelete() : mergeOk(path));

  it("deletes the branch only after the merge went through", async () => {
    const { o, calls } = setup(routed(() => new Response(null, { status: 204 })));
    expect(await mergeChange(5, "merge", SHA, o, mine)).toEqual({ ok: true, url: "https://github.com/Acme/registry/pull/5", branch: "deleted" });
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual(["PUT /repos/Acme/registry/pulls/5/merge", `DELETE ${refsPath}`]);
    expect(calls[1]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("does not delete when the merge is refused", async () => {
    const { o, calls } = setup((path, call) => (call.method === "PUT" ? json({ message: "not mergeable" }, 405) : routed(() => new Response(null, { status: 204 }))(path, call)));
    const result = await mergeChange(5, "merge", SHA, o, mine);
    expect(result.ok).toBe(false);
    expect(calls.map((call) => call.method)).toEqual(["PUT"]);
  });

  it("does not delete when no branch is given, and never deletes a name that is not the tool's own", async () => {
    const { o, calls } = setup(mergeOk);
    expect(await mergeChange(5, "merge", SHA, o)).toEqual({ ok: true, url: "https://github.com/Acme/registry/pull/5" });
    for (const branch of ["main", "feature/x", `${PRODUCT.command}/x`, `${mine}/../main`]) {
      const result = await mergeChange(5, "merge", SHA, o, branch);
      expect(result).toEqual({ ok: true, url: "https://github.com/Acme/registry/pull/5" });
    }
    expect(calls.every((call) => call.method === "PUT")).toBe(true);
  });

  it.each([
    ["is already gone (422 saying so)", () => json({ message: "Reference does not exist" }, 422), "gone"],
    ["is refused for another reason (422)", () => json({ message: "Validation Failed" }, 422), "failed"],
    ["is refused with no reason given (422)", () => new Response("", { status: 422 }), "failed"],
    ["is not authorised (401)", () => json({ message: "Bad credentials" }, 401), "refused"],
    ["is already gone (404)", () => json({ message: "Not Found" }, 404), "gone"],
    ["is refused (403)", () => json({ message: `${HOSTILE} ${TOKEN}` }, 403), "refused"],
    ["fails on GitHub's side (500)", () => json({}, 500), "failed"],
  ] as const)("keeps the merge a success when the branch %s", async (_name, answer, outcome) => {
    const { o } = setup(routed(answer));
    const result = await mergeChange(5, "merge", SHA, o, mine);
    expect(result).toEqual({ ok: true, url: "https://github.com/Acme/registry/pull/5", branch: outcome });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("keeps the merge a success when GitHub cannot be reached for the delete", async () => {
    const { o } = setup(routed(() => {
      throw new TypeError("fetch failed");
    }));
    expect(await mergeChange(5, "merge", SHA, o, mine)).toMatchObject({ ok: true, branch: "failed" });
  });
});

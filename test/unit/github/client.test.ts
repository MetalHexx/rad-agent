import { describe, expect, it } from "vitest";
import { GITHUB_API, GitHubError, authed, fetchErrorWords, request, type GitHubSource } from "../../../src/github/client.js";
import { commitFiles, createBranch, deleteFile, listTree, putFile, readFile } from "../../../src/github/files.js";
import { graphql } from "../../../src/github/graphql.js";
import { commentOnPull, deleteBranch, fetchPull, fetchPullFiles, mergePull, openPull, requestReviews, submitReview, updatePull } from "../../../src/github/pulls.js";
import { createRepo, fetchLogin, fetchOrgs, fetchReach, fetchRepoAccess, fetchTeamMembership, fetchUser } from "../../../src/github/repos.js";
import { SHA, json, kindOf, real, recorder, text } from "../../support/github-fetch.js";

const calls: [string, (src: GitHubSource) => Promise<unknown>][] = [
  ["fetchRepoAccess", (src) => fetchRepoAccess(src)],
  ["fetchLogin", (src) => fetchLogin(src)],
  ["fetchTeamMembership", (src) => fetchTeamMembership(src, "acme/core", "ann")],
  ["fetchUser", (src) => fetchUser(src, "ann")],
  ["fetchReach", (src) => fetchReach(src, "ann")],
  ["fetchOrgs", (src) => fetchOrgs(src)],
  ["createRepo", (src) => createRepo(src, { owner: "acme", login: "ann", name: "n", description: "d" })],
  ["readFile", (src) => readFile(src, "a.md", "main")],
  ["putFile", (src) => putFile(src, { path: "a.md", text: "t", message: "m" })],
  ["deleteFile", (src) => deleteFile(src, { path: "a.md", message: "m", branch: "x", sha: SHA })],
  ["createBranch", (src) => createBranch(src, "x", "main")],
  ["commitFiles", (src) => commitFiles(src, { branch: "x", files: [{ path: "a.md", text: "t" }], message: "m" })],
  ["listTree", (src) => listTree(src, "main")],
  ["openPull", (src) => openPull(src, { title: "t", body: "b", head: "h", base: "main" })],
  ["fetchPull", (src) => fetchPull(src, 3)],
  ["fetchPullFiles", (src) => fetchPullFiles(src, 3)],
  ["mergePull", (src) => mergePull(src, 3, "merge", SHA)],
  ["deleteBranch", (src) => deleteBranch(src, "x/y")],
  ["updatePull", (src) => updatePull(src, 3, { title: "t" })],
  ["requestReviews", (src) => requestReviews(src, 3, ["ann"])],
  ["submitReview", (src) => submitReview(src, 3, { event: "APPROVE", commit: SHA })],
  ["commentOnPull", (src) => commentOnPull(src, 3, "hi")],
  ["graphql", (src) => graphql(src, { name: "Q", query: "{ viewer { login } }", variables: {} })],
];

describe("sign-in calls: the token rule", () => {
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
});

describe("request", () => {
  const send = (status: number, passStatuses?: number[]) =>
    request(real(recorder(() => text("body", status)).fetch), { method: "GET", path: "/x", accept: "a", anonymousRetry: false, ...(passStatuses ? { passStatuses } : {}) });

  it("maps 401, 403, 404 and other failures to errors by default", async () => {
    expect(await kindOf(send(401))).toBe("access");
    expect(await kindOf(send(403))).toBe("access");
    expect(await kindOf(send(404))).toBe("not-found");
    expect(await kindOf(send(422))).toBe("bad-response");
  });

  it("returns a status the caller passes as a value, even 401, 403 and 404", async () => {
    for (const status of [401, 403, 404, 409, 422]) expect(await send(status, [status])).toEqual({ status, text: "body" });
    expect(await kindOf(send(403, [404, 422]))).toBe("access");
  });
});

describe("authed", () => {
  it("throws access before any request when there is no token", () => {
    expect(() => authed({ apiBase: GITHUB_API, repo: "a/b" }, { method: "GET", path: "/user" })).toThrow(GitHubError);
  });
});

describe("fetchErrorWords", () => {
  it("gives fixed words by kind, never the error's own message", () => {
    expect(fetchErrorWords(new GitHubError("unreachable", "ECONNRESET to 10.0.0.1"))).toBe("couldn't reach GitHub");
    expect(fetchErrorWords(new GitHubError("access", "token abc"))).toBe("GitHub didn't accept your sign-in. Run \"gh auth login\" in a terminal, then try again");
    expect(fetchErrorWords(new Error("anything"))).toBe("GitHub answered with an error");
  });
});

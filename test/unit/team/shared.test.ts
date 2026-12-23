import { describe, expect, it } from "vitest";
import { GitHubError } from "../../../src/github/client.js";
import { TEAM_FIELDS, fetchTeam, readTeamNow, withGitHub } from "../../../src/team/shared.js";
import { INERT } from "../../support/github-fetch.js";
import { TEAM_YML, setup } from "./harness.js";

describe("withGitHub", () => {
  it("runs with a borrowed sign-in and returns the value", async () => {
    const { env } = setup();
    const result = await withGitHub(env("Acme/team"), "look", async (src) => `${src.repo}:${src.token}`);
    expect(result).toEqual({ ok: true, value: "Acme/team:test-token" });
  });

  it("says there is no sign-in instead of asking GitHub", async () => {
    const { env, world } = setup();
    const result = await withGitHub({ ...env("Acme/team"), env: {}, run: async () => ({ code: 1, stdout: "", stderr: "" }) }, "look at the team", async () => 1);
    expect(result).toEqual({ ok: false, text: "Couldn't look at the team: you're not signed in to GitHub. Run \"gh auth login\" in a terminal, then try again." });
    expect(world.requests).toEqual([]);
  });

  it("turns a GitHub error into fixed words, never its message", async () => {
    const { env } = setup();
    const result = await withGitHub(env("Acme/team"), "look", async () => {
      throw new GitHubError("access", "HTTP 401 for secret-ish detail");
    });
    expect(result).toEqual({ ok: false, text: "Couldn't look: GitHub didn't accept your sign-in. Run \"gh auth login\" in a terminal, then try again." });
    const other = await withGitHub(env("Acme/team"), "look", async () => {
      throw new Error("boom with details");
    });
    expect(other).toEqual({ ok: false, text: "Couldn't look: GitHub answered with an error." });
  });
});

describe("fetchTeam", () => {
  it("reads the person, the repo, the main branch and the team file", async () => {
    const { world, src } = setup("dana-reyes");
    const repo = world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: { "dana-reyes": "write" } });
    const now = await fetchTeam(src("acme/TEAM"));
    expect(now).toMatchObject({ login: "dana-reyes", repo: "Acme/team", isPrivate: true, canWrite: true, empty: false, mainBranch: "main", mainHead: repo.head("main"), productOwner: true });
    expect(now.file.kind === "ok" && now.file.team.name).toBe("Claims");
    expect(world.requests.map((r) => r.operation)).toEqual(["Team"]);
  });

  it("knows a reader, a missing file, a damaged file and an empty repo", async () => {
    const { world, src } = setup("sam-ortiz");
    world.addRepo("Acme/read", { files: { "team/team.yml": TEAM_YML }, access: { "sam-ortiz": "read" } });
    world.addRepo("Acme/none", { files: { "README.md": "x" }, access: { "sam-ortiz": "write" } });
    world.addRepo("Acme/bad", { files: { "team/team.yml": "version: x\n" }, access: { "sam-ortiz": "write" } });
    world.addRepo("Acme/empty", { access: { "sam-ortiz": "write" } });
    expect(await fetchTeam(src("Acme/read"))).toMatchObject({ canWrite: false, productOwner: false, file: { kind: "ok" } });
    expect(await fetchTeam(src("Acme/none"))).toMatchObject({ canWrite: true, file: { kind: "none" } });
    expect(await fetchTeam(src("Acme/bad"))).toMatchObject({ file: { kind: "unreadable", line: 1 } });
    const empty = await fetchTeam(src("Acme/empty"));
    expect(empty).toMatchObject({ empty: true, mainBranch: "main", file: { kind: "none" } });
    expect(empty.mainHead).toBeUndefined();
  });

  it("can't read a team file GitHub only sends part of, and says so instead of failing", async () => {
    const { world, src } = setup("dana-reyes");
    world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: { "dana-reyes": "write" } }).truncated.add("team/team.yml");
    expect(await fetchTeam(src("Acme/team"))).toMatchObject({ productOwner: false, file: { kind: "unreadable", line: 1 } });
  });

  it("calls a repo it cannot see not found", async () => {
    const { world, src } = setup("stranger");
    world.addRepo("Acme/secret", { files: {} });
    await expect(fetchTeam(src("Acme/secret"))).rejects.toMatchObject({ kind: "not-found" });
  });

  it("takes the repeated part of the query from TEAM_FIELDS", () => {
    expect(TEAM_FIELDS).toContain("defaultBranchRef");
    expect(TEAM_FIELDS).toContain("HEAD:team/team.yml");
  });
});

describe("readTeamNow", () => {
  const viewer = { login: "dana-reyes" };
  const repository = { nameWithOwner: "Acme/team", isPrivate: false, isEmpty: false, viewerPermission: "MAINTAIN", defaultBranchRef: { name: "trunk", target: { oid: "a".repeat(40) } }, team: null };

  it("counts admin, maintain and write as able to write", () => {
    for (const level of ["ADMIN", "MAINTAIN", "WRITE"]) expect(readTeamNow({ viewer, repository: { ...repository, viewerPermission: level } }).canWrite).toBe(true);
    for (const level of ["TRIAGE", "READ"]) expect(readTeamNow({ viewer, repository: { ...repository, viewerPermission: level } }).canWrite).toBe(false);
  });

  it("does not trust the shape", () => {
    expect(() => readTeamNow({ viewer, repository: { ...repository, isPrivate: "no" } })).toThrow(GitHubError);
    expect(() => readTeamNow({ viewer: {}, repository })).toThrow(GitHubError);
    expect(() => readTeamNow({ viewer, repository: null })).toThrow(GitHubError);
    expect(() => readTeamNow({ viewer, repository: { ...repository, team: { oid: 1 } } })).toThrow(GitHubError);
  });

  it("treats a truncated team file as unreadable", () => {
    expect(readTeamNow({ viewer, repository: { ...repository, team: { oid: "b".repeat(40), text: "version: 1\n", isTruncated: true } } }).file).toEqual({ kind: "unreadable", line: 1 });
  });

  it("keeps hostile text out of the words it will be shown in", () => {
    const now = readTeamNow({ viewer, repository });
    expect(now.mainBranch).toBe("trunk");
    expect(INERT.test(now.login)).toBe(true);
  });
});

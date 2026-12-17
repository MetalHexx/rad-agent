import { describe, expect, it } from "vitest";
import { GITHUB_API } from "../../../src/github/client.js";
import { createRepo, fetchLogin, fetchOrgs, fetchReach, fetchRepo, fetchRepoAccess, fetchTeamMembership, fetchUser } from "../../../src/github/repos.js";
import { HOSTILE } from "../../support/registry-fixtures.js";
import { bodyOf, json, kindOf, real, recorder, text } from "../../support/github-fetch.js";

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

describe("fetchRepo", () => {
  const repo = {
    full_name: "Acme/Widgets",
    private: true,
    default_branch: "trunk",
    permissions: { push: true },
    allow_merge_commit: true,
    allow_squash_merge: false,
    allow_rebase_merge: true,
  };

  it("reads the name as GitHub writes it, privacy, default branch, push and merge methods", async () => {
    const { fetch, calls } = recorder(() => json(repo));
    expect(await fetchRepo(real(fetch))).toEqual({ name: "Acme/Widgets", push: true, isPrivate: true, defaultBranch: "trunk", mergeMethods: ["merge", "rebase"] });
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry`);
  });

  it.each([
    ["no name", { ...repo, full_name: undefined }],
    ["no privacy flag", { ...repo, private: "yes" }],
    ["no default branch", { ...repo, default_branch: "" }],
  ])("rejects a body with %s", async (_name, bad) => {
    expect(await kindOf(fetchRepo(real(recorder(() => json(bad)).fetch)))).toBe("bad-response");
  });

  it("maps a missing repo to not-found", async () => {
    expect(await kindOf(fetchRepo(real(recorder(() => text("", 404)).fetch)))).toBe("not-found");
  });
});

describe("fetchUser", () => {
  it("returns the login as GitHub writes it, encoding what was asked", async () => {
    const { fetch, calls } = recorder(() => json({ login: "Ann-Lee" }));
    expect(await fetchUser(real(fetch), "ann lee/../x")).toBe("Ann-Lee");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/users/ann%20lee%2F..%2Fx`);
  });

  it("is undefined when there is no such account, and rejects a malformed login", async () => {
    expect(await fetchUser(real(recorder(() => text("", 404)).fetch), "nobody")).toBeUndefined();
    expect(await kindOf(fetchUser(real(recorder(() => json({ login: HOSTILE })).fetch), "x"))).toBe("bad-response");
    expect(await kindOf(fetchUser(real(recorder(() => text("", 403)).fetch), "x"))).toBe("access");
  });
});

describe("fetchReach", () => {
  const reach = async (permission: unknown) => fetchReach(real(recorder(() => json({ permission })).fetch), "ann");

  it("asks for the person's permission, encoded", async () => {
    const { fetch, calls } = recorder(() => json({ permission: "write" }));
    await fetchReach(real(fetch), "a b");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/collaborators/a%20b/permission`);
  });

  it("counts admin as write, and passes read and none through", async () => {
    expect(await reach("admin")).toBe("write");
    expect(await reach("write")).toBe("write");
    expect(await reach("read")).toBe("read");
    expect(await reach("none")).toBe("none");
  });

  it("treats a 404 as none, and rejects a permission it does not know", async () => {
    expect(await fetchReach(real(recorder(() => text("", 404)).fetch), "ann")).toBe("none");
    expect(await kindOf(reach("owner"))).toBe("bad-response");
    expect(await kindOf(fetchReach(real(recorder(() => text("", 403)).fetch), "ann"))).toBe("access");
  });
});

describe("fetchOrgs", () => {
  it("lists the logins of the first page", async () => {
    const { fetch, calls } = recorder(() => json([{ login: "acme" }, { login: "other-org" }]));
    expect(await fetchOrgs(real(fetch))).toEqual(["acme", "other-org"]);
    expect(calls[0]!.url).toBe(`${GITHUB_API}/user/orgs?per_page=100`);
  });

  it("rejects a malformed list", async () => {
    expect(await kindOf(fetchOrgs(real(recorder(() => json({})).fetch)))).toBe("bad-response");
    expect(await kindOf(fetchOrgs(real(recorder(() => json([{ login: 1 }])).fetch)))).toBe("bad-response");
  });
});

describe("createRepo", () => {
  const made = { full_name: "Acme/notes", default_branch: "main" };
  const o = { owner: "Acme", login: "ann", name: "notes", description: "Notes" };

  it("makes a private repo with a first commit under an organization", async () => {
    const { fetch, calls } = recorder(() => json(made, 201));
    expect(await createRepo(real(fetch), o)).toEqual({ ok: true, repo: "Acme/notes", defaultBranch: "main" });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/orgs/Acme/repos`);
    expect(bodyOf(calls[0]!)).toEqual({ name: "notes", description: "Notes", private: true, auto_init: true });
  });

  it("uses the person's own account when the owner is their login, ignoring case", async () => {
    const { fetch, calls } = recorder(() => json({ full_name: "Ann/notes", default_branch: "main" }, 201));
    await createRepo(real(fetch), { ...o, owner: "Ann", login: "ann" });
    expect(calls[0]!.url).toBe(`${GITHUB_API}/user/repos`);
  });

  it("returns a taken name and a refusal as values, not errors", async () => {
    expect(await createRepo(real(recorder(() => json({ message: "x" }, 422)).fetch), o)).toEqual({ ok: false, why: "name-taken" });
    expect(await createRepo(real(recorder(() => text("", 403)).fetch), o)).toEqual({ ok: false, why: "not-allowed" });
    expect(await createRepo(real(recorder(() => text("", 404)).fetch), o)).toEqual({ ok: false, why: "not-allowed" });
  });

  it("throws for any other failure and for a reply without a default branch", async () => {
    expect(await kindOf(createRepo(real(recorder(() => text("", 500)).fetch), o))).toBe("bad-response");
    expect(await kindOf(createRepo(real(recorder(() => json({ full_name: "a/b" }, 201)).fetch), o))).toBe("bad-response");
  });
});

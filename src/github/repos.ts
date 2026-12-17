import { GitHubError, authed, badResponse, getJson, isRecord, parseJson, repoApi, type GitHubSource, type Json } from "./client.js";

export type MergeMethod = "merge" | "squash" | "rebase";

export interface RepoAccess {
  push: boolean;
  /** In GitHub's own default order; empty when the repo does not say. */
  mergeMethods: MergeMethod[];
}

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const TEAM = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100})$/;

function mergeMethodsOf(body: Json): MergeMethod[] {
  const methods: MergeMethod[] = [];
  if (body.allow_merge_commit === true) methods.push("merge");
  if (body.allow_squash_merge === true) methods.push("squash");
  if (body.allow_rebase_merge === true) methods.push("rebase");
  return methods;
}

/** Whether the signed-in person can push to the repo, and the merge methods it allows. */
export async function fetchRepoAccess(src: GitHubSource): Promise<RepoAccess> {
  const body = await getJson(src, repoApi(src), "the repo");
  if (!isRecord(body)) throw badResponse("the repo");
  return { push: isRecord(body.permissions) && body.permissions.push === true, mergeMethods: mergeMethodsOf(body) };
}

/** The login of the signed-in person. */
export async function fetchLogin(src: GitHubSource): Promise<string> {
  const body = await getJson(src, "/user", "the user");
  if (!isRecord(body) || typeof body.login !== "string" || !LOGIN.test(body.login)) throw badResponse("the user");
  return body.login;
}

/** `member` only for an active membership; a pending one, a 404 or a team name we cannot use is `unconfirmed`. */
export async function fetchTeamMembership(src: GitHubSource, team: string, login: string): Promise<"member" | "unconfirmed"> {
  const match = TEAM.exec(team);
  if (!match) return "unconfirmed";
  const path = `/orgs/${encodeURIComponent(match[1]!)}/teams/${encodeURIComponent(match[2]!)}/memberships/${encodeURIComponent(login)}`;
  try {
    const body = await getJson(src, path, "the team membership");
    if (!isRecord(body) || typeof body.state !== "string") throw badResponse("the team membership");
    return body.state === "active" ? "member" : "unconfirmed";
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "not-found") return "unconfirmed";
    throw error;
  }
}

export interface RepoFacts {
  /** `owner/name`, as GitHub writes it. */
  name: string;
  push: boolean;
  isPrivate: boolean;
  defaultBranch: string;
  mergeMethods: MergeMethod[];
}

/** What the signed-in person can see of the repo `src.repo`. */
export async function fetchRepo(src: GitHubSource): Promise<RepoFacts> {
  const body = await getJson(src, repoApi(src), "the repo");
  if (
    !isRecord(body) ||
    typeof body.full_name !== "string" ||
    body.full_name === "" ||
    typeof body.private !== "boolean" ||
    typeof body.default_branch !== "string" ||
    body.default_branch === ""
  ) {
    throw badResponse("the repo");
  }
  return {
    name: body.full_name,
    push: isRecord(body.permissions) && body.permissions.push === true,
    isPrivate: body.private,
    defaultBranch: body.default_branch,
    mergeMethods: mergeMethodsOf(body),
  };
}

/** The login as GitHub writes it, or undefined when there is no such account. */
export async function fetchUser(src: GitHubSource, login: string): Promise<string | undefined> {
  try {
    const body = await getJson(src, `/users/${encodeURIComponent(login)}`, "the user");
    if (!isRecord(body) || typeof body.login !== "string" || !LOGIN.test(body.login)) throw badResponse("the user");
    return body.login;
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "not-found") return undefined;
    throw error;
  }
}

export type Reach = "write" | "read" | "none";

/** What `login` can do in the repo: admin counts as write; someone with no access, or who is not found, is `none`. */
export async function fetchReach(src: GitHubSource, login: string): Promise<Reach> {
  try {
    const body = await getJson(src, `${repoApi(src)}/collaborators/${encodeURIComponent(login)}/permission`, "the permission");
    if (!isRecord(body)) throw badResponse("the permission");
    switch (body.permission) {
      case "admin":
      case "write":
        return "write";
      case "read":
        return "read";
      case "none":
        return "none";
      default:
        throw badResponse("the permission");
    }
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "not-found") return "none";
    throw error;
  }
}

/** The organizations the signed-in person belongs to (the first 100). */
export async function fetchOrgs(src: GitHubSource): Promise<string[]> {
  const body = await getJson(src, "/user/orgs?per_page=100", "the organizations");
  if (!Array.isArray(body)) throw badResponse("the organizations");
  return body.map((org) => {
    if (!isRecord(org) || typeof org.login !== "string" || !LOGIN.test(org.login)) throw badResponse("the organizations");
    return org.login;
  });
}

export type CreateResult = { ok: true; repo: string; defaultBranch: string } | { ok: false; why: "name-taken" | "not-allowed" };

/** Always private. `owner` equal to `login` (ignoring case) is the person's own account, anything else an organization. */
export async function createRepo(src: GitHubSource, o: { owner: string; login: string; name: string; description: string }): Promise<CreateResult> {
  const own = o.owner.toLowerCase() === o.login.toLowerCase();
  const reply = await authed(src, {
    method: "POST",
    path: own ? "/user/repos" : `/orgs/${encodeURIComponent(o.owner)}/repos`,
    body: { name: o.name, description: o.description, private: true, auto_init: true },
    passStatuses: [403, 404, 422],
  });
  if (reply.status === 422) return { ok: false, why: "name-taken" };
  if (reply.status === 403 || reply.status === 404) return { ok: false, why: "not-allowed" };
  const body = parseJson(reply.text, "the new repo");
  if (!isRecord(body) || typeof body.full_name !== "string" || typeof body.default_branch !== "string" || body.default_branch === "") throw badResponse("the new repo");
  return { ok: true, repo: body.full_name, defaultBranch: body.default_branch };
}

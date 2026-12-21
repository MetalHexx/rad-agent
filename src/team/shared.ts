import { GitHubError, badResponse, fetchErrorWords, isRecord, type FetchLike, type GitHubSource } from "../github/client.js";
import { borrowGitHubToken } from "../github/credentials.js";
import { graphql } from "../github/graphql.js";
import type { RunCommand } from "../github/run.js";
import { isProductOwner, readTeamFile, type TeamFile } from "./team-file.js";
import { NO_SIGN_IN, failedTo } from "./words.js";

export interface SharedEnv {
  env: NodeJS.ProcessEnv;
  /** The shared repo's `owner/name`. */
  repo: string;
  apiBase: string;
  fetch?: FetchLike;
  run?: RunCommand;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export type Failure = { ok: false; text: string };

/**
 * Borrows a sign-in for this one call, runs `fn` with it, and turns any failure into fixed words:
 * "Couldn't <doing>: <why>." A GitHub error's own message is for logs, never for the person or the agent.
 */
export async function withGitHub<T>(o: SharedEnv, doing: string, fn: (src: GitHubSource) => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
  const token = await borrowGitHubToken(o.env, o.run);
  if (token === undefined) return { ok: false, text: failedTo(doing, NO_SIGN_IN) };
  const src: GitHubSource = { apiBase: o.apiBase, repo: o.repo, token, ...(o.fetch ? { fetch: o.fetch } : {}) };
  try {
    return { ok: true, value: await fn(src) };
  } catch (error) {
    return { ok: false, text: failedTo(doing, fetchErrorWords(error)) };
  }
}

export interface TeamNow {
  login: string;
  /** `owner/name` as GitHub writes it. */
  repo: string;
  isPrivate: boolean;
  canWrite: boolean;
  empty: boolean;
  mainBranch: string;
  mainHead?: string;
  file: { kind: "none" } | { kind: "unreadable"; line: number } | { kind: "ok"; team: TeamFile; text: string; sha: string };
  /** Of the signed-in person, from the main branch. */
  productOwner: boolean;
}

/** The part of every shared-repo query that goes inside `repository(owner: $owner, name: $name) { ... }`. */
export const TEAM_FIELDS = `
  nameWithOwner isPrivate isEmpty viewerPermission
  defaultBranchRef { name target { oid } }
  team: object(expression: "HEAD:team/team.yml") { ... on Blob { oid text isTruncated } }
`;

const TEAM_QUERY = `query Team($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {${TEAM_FIELDS}}
}`;

const WRITE_LEVELS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
const EMPTY_REPO_BRANCH = "main";

/** The team file as GitHub sent it. One too large to send whole has no text to trust, and may come with none at all. */
function readTeamBlob(blob: unknown): TeamNow["file"] {
  if (blob === null || blob === undefined) return { kind: "none" };
  if (!isRecord(blob) || typeof blob.oid !== "string") throw badResponse("the team file");
  if (blob.isTruncated === true) return { kind: "unreadable", line: 1 };
  if (typeof blob.text !== "string") throw badResponse("the team file");
  const read = readTeamFile(blob.text);
  return read.ok ? { kind: "ok", team: read.team, text: blob.text, sha: blob.oid } : { kind: "unreadable", line: read.line };
}

/** Turns the answer to a query built on `TEAM_FIELDS` into what is known of the team. */
export function readTeamNow(data: Record<string, unknown>): TeamNow {
  const viewer = data.viewer;
  const repository = data.repository;
  if (!isRecord(viewer) || typeof viewer.login !== "string" || viewer.login === "") throw badResponse("the user");
  if (repository === null || repository === undefined) throw new GitHubError("not-found", "GitHub answered with no repository");
  if (
    !isRecord(repository) ||
    typeof repository.nameWithOwner !== "string" ||
    typeof repository.isPrivate !== "boolean" ||
    typeof repository.isEmpty !== "boolean" ||
    typeof repository.viewerPermission !== "string"
  ) {
    throw badResponse("the repo");
  }
  const branch = repository.defaultBranchRef;
  const ref = isRecord(branch) ? branch : undefined;
  if (branch !== null && branch !== undefined && (!ref || typeof ref.name !== "string" || ref.name === "")) throw badResponse("the main branch");
  const target = isRecord(ref?.target) ? ref.target : undefined;
  const mainHead = typeof target?.oid === "string" && target.oid !== "" ? target.oid : undefined;

  const file = readTeamBlob(repository.team);
  return {
    login: viewer.login,
    repo: repository.nameWithOwner,
    isPrivate: repository.isPrivate,
    canWrite: WRITE_LEVELS.has(repository.viewerPermission),
    empty: repository.isEmpty,
    mainBranch: ref ? (ref.name as string) : EMPTY_REPO_BRANCH,
    ...(mainHead ? { mainHead } : {}),
    file,
    productOwner: file.kind === "ok" && isProductOwner(file.team, viewer.login),
  };
}

/** The owner and name of `src.repo`, for a query's variables. */
export function repoVariables(src: GitHubSource): { owner: string; name: string } {
  const [owner = "", name = ""] = src.repo.split("/");
  return { owner, name };
}

/** What the shared repo says of the team, its main branch and the signed-in person. */
export async function fetchTeam(src: GitHubSource): Promise<TeamNow> {
  return readTeamNow(await graphql(src, { name: "Team", query: TEAM_QUERY, variables: repoVariables(src) }));
}

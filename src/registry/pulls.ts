import { ownershipOf, type Ownership } from "./codeowners.js";
import { borrowGitHubToken } from "./credentials.js";
import {
  RegistryFetchError,
  fetchChecks,
  fetchCodeowners,
  fetchLogin,
  fetchPull,
  fetchPullFiles,
  fetchRepoAccess,
  fetchTeamMembership,
  mergePull,
  type ChecksState,
  type FetchLike,
  type GitHubSource,
  type MergeMethod,
  type PullState,
} from "./github.js";
import { pullUrl } from "./personal.js";
import type { RunCommand } from "./run.js";
import { quoteRegistryText } from "./text.js";

export interface PullsEnv {
  env: NodeJS.ProcessEnv;
  /** The registry's `owner/name`. */
  registry: string;
  apiBase: string;
  fetch?: FetchLike;
  run?: RunCommand;
}

export type PullsFailure = { ok: false; text: string };

const SIGN_IN = "no GitHub sign-in: set GH_TOKEN or run gh auth login";
const FAILURE_WORDS: Record<RegistryFetchError["kind"], string> = {
  unreachable: "couldn't reach GitHub",
  access: "GitHub refused access: set GH_TOKEN or run gh auth login",
  "not-found": "not found, or no access to it",
  "too-large": "GitHub answered with an error",
  "bad-response": "GitHub answered with an error",
};

/** Fixed words only: a fetch error's own message is for logs, never for the person or the agent. */
function failure(action: string, error: unknown): PullsFailure {
  const words = error instanceof RegistryFetchError ? FAILURE_WORDS[error.kind] : FAILURE_WORDS["bad-response"];
  return { ok: false, text: `Couldn't ${action}: ${words}.` };
}

async function sourceOf(o: PullsEnv): Promise<GitHubSource | undefined> {
  const token = await borrowGitHubToken(o.env, o.run);
  if (token === undefined) return undefined;
  return { apiBase: o.apiBase, repo: o.registry, token, ...(o.fetch ? { fetch: o.fetch } : {}) };
}

/** The pull request's state and its check runs. */
export async function checkPull(
  number: number,
  o: PullsEnv,
): Promise<{ ok: true; pull: PullState; checks: ChecksState; url: string } | PullsFailure> {
  const src = await sourceOf(o);
  if (!src) return { ok: false, text: `Couldn't check the pull request: ${SIGN_IN}.` };
  try {
    const pull = await fetchPull(src, number);
    const checks = await fetchChecks(src, pull.headSha);
    return { ok: true, pull, checks, url: pullUrl(o.registry, number) };
  } catch (error) {
    return failure("check the pull request", error);
  }
}

/** Everything the person needs to decide on a merge: the pull request, its checks, who owns its files, and the method. */
export async function prepareMerge(
  number: number,
  o: PullsEnv,
): Promise<{ ok: true; pull: PullState; checks: ChecksState; ownership: Ownership; method: MergeMethod; url: string } | PullsFailure> {
  const src = await sourceOf(o);
  if (!src) return { ok: false, text: `Couldn't prepare the merge: ${SIGN_IN}.` };
  try {
    const [login, pull, access] = await Promise.all([fetchLogin(src), fetchPull(src, number), fetchRepoAccess(src)]);
    const [checks, files, codeowners] = await Promise.all([
      fetchChecks(src, pull.headSha),
      fetchPullFiles(src, number),
      fetchCodeowners(src, pull.base),
    ]);
    const ownership = await ownershipOf(codeowners, files, {
      login,
      teamMember: async (team) => {
        try {
          return await fetchTeamMembership(src, team, login);
        } catch {
          return "unconfirmed";
        }
      },
    });
    return { ok: true, pull, checks, ownership, method: access.mergeMethods[0] ?? "merge", url: pullUrl(o.registry, number) };
  } catch (error) {
    return failure("prepare the merge", error);
  }
}

/** Merges the pull request. GitHub's refusal is shown as its own sanitized message, quoted. */
export async function mergeChange(number: number, method: MergeMethod, o: PullsEnv): Promise<{ ok: true; url: string } | PullsFailure> {
  const src = await sourceOf(o);
  if (!src) return { ok: false, text: `Couldn't merge the pull request: ${SIGN_IN}.` };
  try {
    const result = await mergePull(src, number, method);
    if (result.ok) return { ok: true, url: pullUrl(o.registry, number) };
    const why = result.message === "" ? "" : `: ${quoteRegistryText(result.message, 160)}`;
    return { ok: false, text: `GitHub refused the merge (HTTP ${result.status})${why}.` };
  } catch (error) {
    return failure("merge the pull request", error);
  }
}

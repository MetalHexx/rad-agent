import { ownershipOf, type Ownership } from "./codeowners.js";
import { borrowGitHubToken } from "../github/credentials.js";
import { PRODUCT } from "../product.js";
import { GitHubError, fetchErrorWords, type FetchLike, type GitHubSource } from "../github/client.js";
import { fetchChecks, fetchCodeowners, type ChecksState } from "./github.js";
import { fetchLogin, fetchRepoAccess, fetchTeamMembership, type MergeMethod } from "../github/repos.js";
import { deleteBranch, fetchPull, fetchPullFiles, mergePull, type PullState } from "../github/pulls.js";
import { pullUrl } from "./personal.js";
import type { RunCommand } from "../github/run.js";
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

/** A branch the tool itself makes for a pull request: `<command>/<words>-<yyyymmdd>-<hhmmss>`. */
const OWN_BRANCH = new RegExp(`^${PRODUCT.command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[a-z0-9]+(-[a-z0-9]+)*-\\d{8}-\\d{6}$`);

/** What became of the branch after a merge. */
export type BranchOutcome = "deleted" | "gone" | "refused" | "failed";

/**
 * The branch of a pull request this tool opened from the registry repo itself, the only one it offers to delete. A branch
 * with another name, or one from a fork, is left alone: deleting a name that is not ours could remove someone else's work.
 */
export function ownBranch(pull: PullState): string | undefined {
  return pull.sameRepo === true && pull.headRef !== undefined && OWN_BRANCH.test(pull.headRef) ? pull.headRef : undefined;
}

/**
 * Deletes the branch after a merge went through. A failure never undoes the merge; it comes back as an outcome. GitHub's
 * 422 means "gone" only when it says the reference does not exist, since it also answers other validation failures.
 */
async function removeBranch(src: GitHubSource, branch: string): Promise<BranchOutcome> {
  try {
    const result = await deleteBranch(src, branch);
    if (result.ok) return "deleted";
    return /does not exist/i.test(result.message) ? "gone" : "failed";
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "access") return "refused";
    return error instanceof GitHubError && error.kind === "not-found" ? "gone" : "failed";
  }
}

/** Fixed words only: a fetch error's own message is for logs, never for the person or the agent. */
function failure(action: string, error: unknown): PullsFailure {
  return { ok: false, text: `Couldn't ${action}: ${fetchErrorWords(error)}.` };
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

/**
 * Merges the pull request if its head is still `headSha`, the head `prepareMerge` read the checks at. GitHub's refusal,
 * a head that moved meanwhile included, is shown as its own sanitized message, quoted. With `branch` (one `ownBranch`
 * returned) it deletes that branch once the merge has succeeded, and only then; any other name is never deleted.
 */
export async function mergeChange(
  number: number,
  method: MergeMethod,
  headSha: string,
  o: PullsEnv,
  branch?: string,
): Promise<{ ok: true; url: string; branch?: BranchOutcome } | PullsFailure> {
  const src = await sourceOf(o);
  if (!src) return { ok: false, text: `Couldn't merge the pull request: ${SIGN_IN}.` };
  try {
    const result = await mergePull(src, number, method, headSha);
    if (result.ok) {
      const outcome = branch !== undefined && OWN_BRANCH.test(branch) ? await removeBranch(src, branch) : undefined;
      return { ok: true, url: pullUrl(o.registry, number), ...(outcome !== undefined ? { branch: outcome } : {}) };
    }
    const why = result.message === "" ? "" : `: ${quoteRegistryText(result.message, 160)}`;
    return { ok: false, text: `GitHub refused the merge (HTTP ${result.status})${why}.` };
  } catch (error) {
    return failure("merge the pull request", error);
  }
}

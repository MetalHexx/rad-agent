import { COMMIT, GitHubError, authed, badResponse, get, getJson, isCount, isRecord, repoApi, repoPath, type GitHubSource } from "../github/client.js";
import { CODEOWNERS_PATHS } from "./codeowners.js";
import { sanitizeRegistryText } from "./text.js";

const MAX_CHECK_NAME = 60;
const MAX_FAILED_NAMES = 5;
const FAILING = new Set(["failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure"]);
const PASSING = new Set(["success", "neutral", "skipped"]);

/** The commit `published` points at: a 40-hex sha. */
export async function fetchPublishedCommit(src: GitHubSource): Promise<string> {
  const text = (await get(src, `/repos/${repoPath(src.repo)}/commits/published`, "application/vnd.github.sha")).trim();
  if (!COMMIT.test(text)) throw new GitHubError("bad-response", "the published commit is not a sha");
  return text;
}

/** The text of `registry.json` at `commit`. */
export function fetchRegistryText(src: GitHubSource, commit: string): Promise<string> {
  return get(src, `/repos/${repoPath(src.repo)}/contents/registry.json?ref=${encodeURIComponent(commit)}`, "application/vnd.github.raw+json");
}

export type ChecksState = { kind: "passed"; total: number } | { kind: "pending"; total: number } | { kind: "failed"; failed: string[] };

/** The check runs at `sha`, summarised. No runs, or more runs than the first page shows, is not `passed`. */
export async function fetchChecks(src: GitHubSource, sha: string): Promise<ChecksState> {
  const body = await getJson(src, `${repoApi(src)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`, "the check runs");
  if (!isRecord(body) || !Array.isArray(body.check_runs)) throw badResponse("the check runs");
  const runs: { name: string; status: string; conclusion: string | null }[] = [];
  for (const run of body.check_runs) {
    if (
      !isRecord(run) ||
      typeof run.name !== "string" ||
      typeof run.status !== "string" ||
      (run.conclusion !== null && run.conclusion !== undefined && typeof run.conclusion !== "string")
    ) {
      throw badResponse("the check runs");
    }
    runs.push({ name: run.name, status: run.status, conclusion: run.conclusion ?? null });
  }
  const failed = runs
    .filter((run) => run.status === "completed" && run.conclusion !== null && FAILING.has(run.conclusion))
    .slice(0, MAX_FAILED_NAMES)
    .map((run) => sanitizeRegistryText(run.name, MAX_CHECK_NAME));
  if (failed.length > 0) return { kind: "failed", failed };
  const total = isCount(body.total_count) ? Math.max(body.total_count, runs.length) : runs.length;
  const allPassed = runs.length === total && runs.every((run) => run.status === "completed" && run.conclusion !== null && PASSING.has(run.conclusion));
  return { kind: runs.length > 0 && allPassed ? "passed" : "pending", total };
}

/** The repo's CODEOWNERS text at `ref`, from the first of GitHub's three locations that has one. */
export async function fetchCodeowners(src: GitHubSource, ref: string): Promise<string | undefined> {
  for (const location of CODEOWNERS_PATHS) {
    const path = `${repoApi(src)}/contents/${location.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`;
    try {
      return (await authed(src, { method: "GET", path, accept: "application/vnd.github.raw+json" })).text;
    } catch (error) {
      if (!(error instanceof GitHubError && error.kind === "not-found")) throw error;
    }
  }
  return undefined;
}

import { COMMIT, GitHubError, authed, badResponse, bestEffort, encodeSegments, getJson, isCount, isNumber, isRecord, messageOf, parseJson, repoApi, type GitHubSource } from "./client.js";
import type { MergeMethod } from "./repos.js";

const MAX_FILE_PAGES = 3;
const FILES_PER_PAGE = 100;

/** Opens a pull request and returns its number. The url is built by the caller, never taken from the response. */
export async function openPull(src: GitHubSource, pr: { title: string; body: string; head: string; base: string }): Promise<number> {
  const reply = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/pulls`,
    body: { title: pr.title, head: pr.head, base: pr.base, body: pr.body },
  });
  const body = parseJson(reply.text, "the new pull request");
  if (!isRecord(body) || !isNumber(body.number)) throw badResponse("the new pull request");
  return body.number;
}

export interface PullState {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  /** The branch the pull request merges into. */
  base: string;
  /** The branch the pull request comes from, when GitHub says. */
  headRef?: string;
  /** Whether that branch is in the registry repo itself and not a fork. Absent when GitHub does not say. */
  sameRepo?: boolean;
}

export async function fetchPull(src: GitHubSource, number: number): Promise<PullState> {
  const body = await getJson(src, `${repoApi(src)}/pulls/${number}`, "the pull request");
  if (!isRecord(body) || !isNumber(body.number) || (body.state !== "open" && body.state !== "closed") || typeof body.merged !== "boolean") {
    throw badResponse("the pull request");
  }
  const head = isRecord(body.head) ? body.head : undefined;
  const baseSide = isRecord(body.base) ? body.base : undefined;
  const sha = head?.sha;
  const base = baseSide?.ref;
  if (typeof sha !== "string" || !COMMIT.test(sha) || typeof base !== "string" || base === "") throw badResponse("the pull request");
  const headRepo = isRecord(head?.repo) ? head.repo.id : undefined;
  const baseRepo = isRecord(baseSide?.repo) ? baseSide.repo.id : undefined;
  return {
    number: body.number,
    state: body.state,
    merged: body.merged,
    headSha: sha,
    base,
    ...(typeof head?.ref === "string" && head.ref !== "" ? { headRef: head.ref } : {}),
    ...(isCount(headRepo) && isCount(baseRepo) ? { sameRepo: headRepo === baseRepo } : {}),
  };
}

/**
 * Deletes the branch `branch` of the repo. 204 is done; GitHub's 422 comes back as a value with its sanitized message
 * (what it says is the caller's to read: "Reference does not exist" is a branch that is already gone), and any other
 * refusal throws, a 401 or 403 as `access`. An empty, `.` or `..` segment is refused before any request, because a URL
 * would normalise it into another path.
 */
export async function deleteBranch(src: GitHubSource, branch: string): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const reply = await authed(src, { method: "DELETE", path: `${repoApi(src)}/git/refs/heads/${encodeSegments(branch)}`, passStatuses: [422] });
  if (reply.status < 300) return { ok: true };
  return { ok: false, status: reply.status, message: messageOf(reply.text) };
}

/** Removes a branch our own code made or is finished with. One that can't be removed is left behind. */
export const dropBranch = (src: GitHubSource, branch: string): Promise<void> => bestEffort(() => deleteBranch(src, branch));

/** The paths a pull request touches, renames counting both names. Refuses a list it cannot read whole (300 files or more). */
export async function fetchPullFiles(src: GitHubSource, number: number): Promise<string[]> {
  const files = new Set<string>();
  for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
    const body = await getJson(src, `${repoApi(src)}/pulls/${number}/files?per_page=${FILES_PER_PAGE}&page=${page}`, "the file list");
    if (!Array.isArray(body)) throw badResponse("the file list");
    for (const item of body) {
      if (!isRecord(item) || typeof item.filename !== "string") throw badResponse("the file list");
      files.add(item.filename);
      if (typeof item.previous_filename === "string") files.add(item.previous_filename);
    }
    if (body.length < FILES_PER_PAGE) return [...files];
  }
  throw new GitHubError("too-large", `the pull request has ${MAX_FILE_PAGES * FILES_PER_PAGE} files or more, more than can be checked`);
}

/**
 * Merges a pull request only if its head is still `sha`; GitHub refuses with 409 when the branch has moved. GitHub's
 * refusals (405, 409, 422) come back as a value; anything else unexpected throws.
 */
export async function mergePull(
  src: GitHubSource,
  number: number,
  method: MergeMethod,
  sha: string,
  words?: { title: string; message: string },
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const reply = await authed(src, {
    method: "PUT",
    path: `${repoApi(src)}/pulls/${number}/merge`,
    body: { merge_method: method, sha, ...(words ? { commit_title: words.title, commit_message: words.message } : {}) },
    passStatuses: [405, 409, 422],
  });
  if (reply.status < 300) return { ok: true };
  return { ok: false, status: reply.status, message: messageOf(reply.text) };
}

/** Changes a pull request's title or body, or closes it. */
export async function updatePull(src: GitHubSource, number: number, change: { title?: string; body?: string; state?: "closed" }): Promise<void> {
  await authed(src, { method: "PATCH", path: `${repoApi(src)}/pulls/${number}`, body: change });
}

/** Asks for reviews from `logins`. Returns the logins GitHub accepted. A refused batch is retried one login at a time. */
export async function requestReviews(src: GitHubSource, number: number, logins: string[]): Promise<string[]> {
  const ask = async (names: string[]): Promise<boolean> => {
    const reply = await authed(src, {
      method: "POST",
      path: `${repoApi(src)}/pulls/${number}/requested_reviewers`,
      body: { reviewers: names },
      passStatuses: [422],
    });
    return reply.status < 300;
  };
  if (logins.length === 0) return [];
  if (await ask(logins)) return logins;
  if (logins.length === 1) return [];
  const accepted: string[] = [];
  for (const login of logins) if (await ask([login])) accepted.push(login);
  return accepted;
}

/** Reviews a pull request at `commit`. GitHub's 422 comes back as a value with its sanitized message. */
export async function submitReview(
  src: GitHubSource,
  number: number,
  r: { event: "REQUEST_CHANGES" | "APPROVE"; body?: string; commit: string },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const reply = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/pulls/${number}/reviews`,
    body: { commit_id: r.commit, event: r.event, ...(r.body !== undefined ? { body: r.body } : {}) },
    passStatuses: [422],
  });
  return reply.status < 300 ? { ok: true } : { ok: false, message: messageOf(reply.text) };
}

/** Adds a comment to the pull request's conversation. */
export async function commentOnPull(src: GitHubSource, number: number, body: string): Promise<void> {
  await authed(src, { method: "POST", path: `${repoApi(src)}/issues/${number}/comments`, body: { body } });
}

// A repo name of `.` or `..` is never a repo: a URL would normalise it into another path.
const REPO_NAME = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
// A GitHub address for a repo: `[https://][www.]github.com/owner/name` or `git@github.com:owner/name`, with an optional `.git` and trailing slash.
const GITHUB_ADDRESS = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i;

// An account name as GitHub allows one. A managed company account (`name_company`) has an underscore. The owner part of a
// repo address above has none yet, so a repo owned by such an account can't be named here; an organization has no underscore.
const LOGIN = /^[A-Za-z0-9_-]{1,39}$/;

/** Whether `text` could be a GitHub login. */
export function isLogin(text: string): boolean {
  return LOGIN.test(text);
}

/** Whether two logins are one account: GitHub keeps their case and never tells them apart by it. */
export const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether `text` is a GitHub repo written `owner/name`. */
export function isRepoName(text: string): boolean {
  return REPO_NAME.test(text);
}

/**
 * What a person typed, as `owner/name`: a GitHub address (the page's, or the clone one, with an optional `.git` or
 * trailing slash) is reduced to its `owner/name` with the case as typed. Anything else, including an address with
 * more path after the repo, is returned unchanged so the caller's own check still refuses it.
 */
export function repoFromAddress(text: string): string {
  const match = GITHUB_ADDRESS.exec(text);
  return match && match[2] !== "." && match[2] !== ".." ? `${match[1]}/${match[2]}` : text;
}

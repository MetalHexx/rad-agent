/** Drafts a repo's registry fields from a folder's git files alone. Reads files and never spawns git. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { slugFor } from "./checks.js";
import { remoteIdentity } from "./identity.js";
import { findGitLocation } from "./location.js";
import { BRANCH, GITHUB, REMOTE, validGithub } from "./model.js";
import type { RegistryIndex } from "./tree.js";

export interface RepoFacts {
  github: string;
  remote: string;
  defaultBranch?: string;
  /** A free slug for the repo, when one fits. */
  name?: string;
}

// https, http or ssh to github.com (userinfo and port allowed), or scp-like `[user@]github.com:owner/name`.
const WEB_URL = /^(?:https?|ssh):\/\/(?:[^/@\s]*@)?github\.com(?::\d*)?\/([^/\s]+)\/([^/\s]+?)\/?$/i;
const SCP_LIKE = /^(?:[^@/\s]+@)?github\.com:([^/\s]+)\/([^/\s]+?)\/?$/i;
const SAFE_REMOTE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const HIDDEN = /[\p{Cc}\p{Cf}]/u;

/** `owner/name` of a github.com remote url, as written and without a trailing `.git`; undefined for any other host or shape. */
function githubOf(url: string): string | undefined {
  const match = WEB_URL.exec(url) ?? SCP_LIKE.exec(url);
  if (!match) return undefined;
  const github = `${match[1]}/${match[2]!.replace(/\.git$/i, "")}`;
  return GITHUB.test(github) && validGithub(github) ? github : undefined;
}

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

const usableBranch = (branch: string | undefined): string | undefined =>
  branch !== undefined && branch !== "" && BRANCH.test(branch) && !HIDDEN.test(branch) ? branch : undefined;

function defaultBranchOf(gitDir: string, commonDir: string, remote: string): string | undefined {
  if (SAFE_REMOTE_NAME.test(remote)) {
    const head = readText(join(commonDir, "refs", "remotes", remote, "HEAD"));
    const prefix = `refs/remotes/${remote}/`;
    const target = /^ref:\s*(\S+)/.exec(head ?? "")?.[1];
    const branch = usableBranch(target?.startsWith(prefix) ? target.slice(prefix.length) : undefined);
    if (branch) return branch;
  }
  return usableBranch(/^ref:\s*refs\/heads\/(\S+)/.exec(readText(join(gitDir, "HEAD")) ?? "")?.[1]);
}

/**
 * `given` as the folder writes it, when `given` names the same thing in another case. The folder's value comes from
 * the remote, so it carries GitHub's own casing, which the registry keeps; a value an agent passes may be lowercased.
 * Anything else (another repo, nothing to compare) is returned as given.
 */
export function asFolderWrites(given: string | undefined, folders: string | undefined): string | undefined {
  return given !== undefined && folders !== undefined && given.toLowerCase() === folders.toLowerCase() ? folders : given;
}

/** `remote` with its `owner/name` in the casing of `github`, when it points at that same repo; its form (https, ssh, `.git`) is kept. */
function remoteInCasing(remote: string, github: string): string {
  if (remoteIdentity(remote) !== github.toLowerCase()) return remote;
  const lower = remote.toLowerCase();
  const at = lower.indexOf(github.toLowerCase());
  return lower.length !== remote.length || at < 0 ? remote : `${remote.slice(0, at)}${github}${remote.slice(at + github.length)}`;
}

const isLower = (text: string): boolean => text === text.toLowerCase();
const hasCapitals = (text: string): boolean => !isLower(text);

/** `given` as `trusted` writes it when they differ only in case; otherwise as given. */
const asTrusted = (given: string, trusted: string | undefined): string => (trusted !== undefined && given.toLowerCase() === trusted.toLowerCase() ? trusted : given);

/**
 * The `github` and `remote` an agent passed, written as GitHub writes them. A value the agent supplied from a
 * lowercased line must not overwrite the casing the registry keeps, so: `github` takes the folder's value when it names
 * the same repo, else the entry's own when the agent's is all lower case and the entry's is not; and `remote` takes
 * the casing of the final `github` when it points at that repo, whatever its form. Anything else is returned as given.
 */
export function writtenAsGitHub(
  given: { github?: string; remote?: string },
  known: { folder?: { github: string }; entry?: { github: string; remote: string } },
): { github?: string; remote?: string } {
  let github = given.github;
  if (github !== undefined) {
    const own = known.entry?.github;
    github = asTrusted(github, known.folder?.github);
    if (github === given.github && isLower(github) && own !== undefined && hasCapitals(own)) github = asTrusted(github, own);
  }
  let remote = given.remote;
  if (remote !== undefined) {
    const own = known.entry?.remote;
    if (isLower(remote) && own !== undefined && hasCapitals(own)) remote = asTrusted(remote, own);
    const reference = github ?? known.folder?.github ?? known.entry?.github;
    if (reference !== undefined) remote = remoteInCasing(remote, reference);
  }
  return { ...(github !== undefined ? { github } : {}), ...(remote !== undefined ? { remote } : {}) };
}

/**
 * The repo a folder is in, as registry fields: `origin` if it is a github.com remote, else the first remote that is.
 * `defaultBranch` is left out when the files do not say (a detached `HEAD`, no remote `HEAD`). Problems are fixed words.
 */
export function draftFromFolder(
  folder: string,
  index: RegistryIndex,
): { ok: true; facts: RepoFacts } | { ok: false; problem: string } {
  const location = findGitLocation(folder);
  if (!location) return { ok: false, problem: "that folder isn't in a git repo" };
  const candidates = location.remotes.flatMap((remote) => {
    const github = githubOf(remote.url);
    return github === undefined ? [] : [{ ...remote, github }];
  });
  const chosen = candidates.find((candidate) => candidate.name === "origin") ?? candidates[0];
  if (!chosen) return { ok: false, problem: "that repo has no GitHub remote, so it can't be registered" };

  const facts: RepoFacts = {
    github: chosen.github,
    remote: REMOTE.test(chosen.url) ? chosen.url : `https://github.com/${chosen.github}`,
  };
  const defaultBranch = defaultBranchOf(location.gitDir, location.commonDir, chosen.name);
  if (defaultBranch !== undefined) facts.defaultBranch = defaultBranch;
  const name = slugFor(chosen.github, index);
  if (name !== undefined) facts.name = name;
  return { ok: true, facts };
}

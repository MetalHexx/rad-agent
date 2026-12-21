import { sameLogin } from "../github/address.js";
import { GitHubError, type GitHubSource } from "../github/client.js";
import { createBranch, deleteFile, putFile } from "../github/files.js";
import { deleteBranch, mergePull, openPull, requestReviews } from "../github/pulls.js";
import { fetchRepoAccess } from "../github/repos.js";
import { quoteText } from "../github/text.js";
import { PRODUCT } from "../product.js";
import type { Failure, TeamNow } from "./shared.js";
import { productOwners } from "./team-file.js";
import { failedTo, mergeRefused, proposeWords, pullBody, MERGE_MOVED, MERGE_WAITING } from "./words.js";

/**
 * What becomes of one file once the change is merged: it reads as `text` (`sha` is the blob it replaces, absent for a new
 * file), or it goes (`sha` is the blob that is removed). The type takes one or the other, never both.
 */
export type TeamChange = {
  path: string;
  title: string;
  /** One plain sentence on what the change does, for the pull request's description. */
  what: string;
} & ({ text: string; sha?: string; remove?: never } | { remove: true; sha: string; text?: never });

/** A change that is open as a pull request, and who can take it in. */
export interface OpenedChange {
  number: number;
  url: string;
  /** The commit it must still be at to be merged. */
  head: string;
  branch: string;
  /** Whether the person who opened it is a product owner, and so can approve it on the spot. */
  byOwner: boolean;
  /** The product owners' GitHub names; none when the team file can't be read. */
  owners: string[];
}

const RETRIES = 3;
const RETRY_MS = 1000;
/** A branch this code makes: `<command>/team-<yyyymmdd>-<hhmmss>`; the only kind it ever deletes. */
const OWN_BRANCH = new RegExp(`^${PRODUCT.command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/team-\\d{8}-\\d{6}$`);

/** `yyyymmdd-hhmmss`, UTC. */
function stampOf(at: Date): string {
  const iso = at.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`;
}

async function dropBranch(src: GitHubSource, branch: string): Promise<void> {
  try {
    await deleteBranch(src, branch);
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
  }
}

/**
 * Puts `change` on a new branch of the shared repo as one commit, opens a pull request into the main branch and asks
 * the other product owners to review it. A GitHub failure throws; a refusal that is part of the answer comes back as
 * words, and the branch is removed again.
 */
export async function proposeChange(
  src: GitHubSource,
  now: TeamNow,
  change: TeamChange,
  at: Date,
): Promise<({ ok: true } & OpenedChange) | Failure> {
  const branch = `${PRODUCT.command}/team-${stampOf(at)}`;
  const fail = (why: Parameters<typeof proposeWords>[0]): Failure => ({ ok: false, text: failedTo("open the change", proposeWords(why)) });
  if ((await createBranch(src, branch, now.mainBranch)) === "exists") return fail("branch-taken");
  try {
    const file = { path: change.path, message: change.title, branch };
    const saved = change.remove
      ? await deleteFile(src, { ...file, sha: change.sha })
      : await putFile(src, { ...file, text: change.text, ...(change.sha !== undefined ? { sha: change.sha } : {}) });
    if (!saved.ok) {
      await dropBranch(src, branch);
      return fail(saved.why);
    }
    const number = await openPull(src, { title: change.title, body: pullBody(change.what), head: branch, base: now.mainBranch });
    const owners = now.file.kind === "ok" ? productOwners(now.file.team).map((member) => member.github) : [];
    try {
      await requestReviews(src, number, owners.filter((login) => !sameLogin(login, now.login)));
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
    }
    return { ok: true, number, url: `https://github.com/${now.repo}/pull/${number}`, head: saved.commit, branch, byOwner: now.productOwner, owners };
  } catch (error) {
    await dropBranch(src, branch);
    throw error;
  }
}

/**
 * Merges exactly `pull.head` (GitHub refuses if the branch has moved) and then deletes the branch. Just after a pull
 * request opens GitHub can answer 405 for a moment, so a 405 is tried up to three times, a second apart; one that stays
 * is a pull request still waiting for its review.
 */
export async function mergeProposed(
  src: GitHubSource,
  pull: { number: number; head: string; branch: string },
  sleep: (ms: number) => Promise<void>,
): Promise<{ ok: true } | { ok: false; waiting: boolean; text: string }> {
  const method = (await fetchRepoAccess(src)).mergeMethods[0] ?? "merge";
  for (let attempt = 1; ; attempt += 1) {
    const result = await mergePull(src, pull.number, method, pull.head);
    if (result.ok) break;
    if (result.status === 405) {
      if (attempt < RETRIES) {
        await sleep(RETRY_MS);
        continue;
      }
      return { ok: false, waiting: true, text: MERGE_WAITING };
    }
    if (result.status === 409) return { ok: false, waiting: false, text: MERGE_MOVED };
    return { ok: false, waiting: false, text: mergeRefused(result.status, result.message === "" ? "" : quoteText(result.message, 160)) };
  }
  if (OWN_BRANCH.test(pull.branch)) await dropBranch(src, pull.branch);
  return { ok: true };
}

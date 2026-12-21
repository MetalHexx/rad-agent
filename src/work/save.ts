import { GitHubError, type GitHubSource } from "../github/client.js";
import { createBranch, putFile } from "../github/files.js";
import { deleteBranch, updatePull } from "../github/pulls.js";
import { fetchTeam, type Failure } from "../team/shared.js";
import { branchOf, dayOf, documentPathOf, idFor } from "./id.js";
import { cleanDomains, cleanTitle, writeIntent } from "./intent.js";
import { fetchItem, type ItemDetail } from "./item.js";
import {
  CHANGED_SAVE,
  GONE,
  NAMES_TAKEN,
  NEEDS_TITLE,
  NO_MAIN,
  cantStart,
  decidedNoSave,
  saveRefused,
  savedAfterAll,
  savedCommit,
  startRefused,
  startedCommit,
  unreadableNoSave,
} from "./words.js";

/** What a person or the agent writes: a title, the text, and optionally the domains it touches. */
export interface DraftText {
  title: string;
  body: string;
  domains?: string[];
}

/** `newer` is the item as it reads now, when someone else saved it first and so nothing was written. */
export type Saved = { ok: true; item: ItemDetail } | (Failure & { newer?: ItemDetail });

const MAX_NAMES = 50;
const fail = (text: string): Failure => ({ ok: false, text });

/** Runs a step whose failure must not undo what came before: only a GitHub failure is swallowed. */
export async function bestEffort(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
  }
}

/** Removes a branch this code made or is finished with; a failure is left alone. */
export const dropBranch = (src: GitHubSource, branch: string): Promise<void> => bestEffort(() => deleteBranch(src, branch));

/**
 * Starts a work item: a name nothing has taken yet (`-2`, `-3` and so on when the day's title is taken, by a branch, a
 * folder on the main branch or any pull request, a declined one included), a new branch from the main head, then
 * the document. If the document can't be written the new branch is removed again. A GitHub failure throws.
 */
export async function startWork(src: GitHubSource, d: DraftText, at: Date): Promise<Saved> {
  const title = cleanTitle(d.title);
  if (title === "") return fail(NEEDS_TITLE);
  const team = await fetchTeam(src);
  if (!team.canWrite) return fail(cantStart(team.repo));
  if (team.empty || team.mainHead === undefined) return fail(NO_MAIN);

  for (let attempt = 1; attempt <= MAX_NAMES; attempt += 1) {
    const id = idFor(at, title, attempt);
    if ((await fetchItem(src, id)) !== undefined) continue;
    const branch = branchOf(id);
    if ((await createBranch(src, branch, team.mainBranch)) === "exists") continue;
    const text = writeIntent({ version: 1, title, askedBy: team.login, date: dayOf(at), domains: cleanDomains(d.domains ?? []), body: d.body });
    try {
      const saved = await putFile(src, { path: documentPathOf(id), text, message: startedCommit(title), branch });
      if (!saved.ok) {
        await dropBranch(src, branch);
        return fail(startRefused(saved.why));
      }
    } catch (error) {
      await dropBranch(src, branch);
      throw error;
    }
    const item = await fetchItem(src, id);
    return item === undefined ? fail(savedAfterAll) : { ok: true, item };
  }
  return fail(NAMES_TAKEN);
}

/**
 * Saves a new version of an open work item's document. `read.blob` is the blob of the text the new version was
 * written from: if the document is another blob by now, nothing is written and the newer item comes back. The asker
 * and the date never change, and an open pull request's title follows the intent's. An accepted or declined item
 * isn't saved. A GitHub failure throws.
 */
export async function saveWork(src: GitHubSource, read: { id: string; blob: string }, d: DraftText): Promise<Saved> {
  const item = await fetchItem(src, read.id);
  if (item === undefined) return fail(GONE);
  if (item.state === "accepted" || item.state === "declined") return fail(decidedNoSave(item.url));
  if (item.unreadable === true) return fail(unreadableNoSave(item.url));
  if (item.blob !== read.blob) return { ok: false, text: CHANGED_SAVE, newer: item };
  const title = cleanTitle(d.title);
  if (title === "") return fail(NEEDS_TITLE);

  const text = writeIntent({ ...item.intent, title, body: d.body, domains: d.domains === undefined ? item.intent.domains : cleanDomains(d.domains) }, item.text);
  if (text !== item.text) {
    const saved = await putFile(src, { path: documentPathOf(read.id), text, message: savedCommit(title), branch: branchOf(read.id), sha: item.blob });
    if (!saved.ok) {
      if (saved.why === "refused") return fail(saveRefused);
      const newer = await fetchItem(src, read.id);
      return newer === undefined ? fail(GONE) : { ok: false, text: CHANGED_SAVE, newer };
    }
  }
  if (item.pull !== undefined) await bestEffort(() => updatePull(src, item.pull!, { title }));
  const now = await fetchItem(src, read.id);
  return now === undefined ? fail(savedAfterAll) : { ok: true, item: now };
}

import { repoPath } from "../github/client.js";

/**
 * Where a work item lives. The id is `<yyyy-mm-dd>-<short-title>`; the folder, the document and the branch all follow
 * from it, and an id that comes from GitHub is used only when it matches this pattern.
 */

const MAX_WORDS = 48;
const MAX_ID = 70;
const ID = /^(\d{4})-(\d{2})-(\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const TREE_PATH = /^(\d{4})\/([^/]+)\/intent\.md$/;
const SPELLED: Record<string, string> = { "\u00df": "ss", "\u00e6": "ae", "\u0153": "oe", "\u00f8": "o", "\u0111": "d", "\u0142": "l" };

/** `yyyy-mm-dd`, UTC. */
export const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

/** Whether `text` is a real calendar day written `yyyy-mm-dd`. */
export function isDay(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

/**
 * Lower-case ASCII words joined by `-`, accents removed, at most 48 characters and cut between words (a single longer
 * word is cut where it stands). `intent` when nothing is left.
 */
export function shortTitle(title: string): string {
  const words = title
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\u00df\u00e6\u0153\u00f8\u0111\u0142]/g, (char) => SPELLED[char]!)
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "");
  let kept = "";
  for (const word of words) {
    const next = kept === "" ? word : `${kept}-${word}`;
    if (next.length > MAX_WORDS) {
      if (kept === "") kept = word.slice(0, MAX_WORDS);
      break;
    }
    kept = next;
  }
  return kept === "" ? "intent" : kept;
}

/** The id for a title started at `at`; `attempt` 2, 3 and so on add `-2`, `-3` when the name is taken. */
export function idFor(at: Date, title: string, attempt = 1): string {
  return `${dayOf(at)}-${shortTitle(title)}${attempt > 1 ? `-${attempt}` : ""}`;
}

/** The id's day and year, or undefined when `id` is not an id. */
export function parseId(id: string): { day: string; year: string } | undefined {
  const match = ID.exec(id);
  if (!match || id.length > MAX_ID) return undefined;
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  return isDay(day) ? { day, year: match[1]! } : undefined;
}

export const isWorkId = (id: string): boolean => parseId(id) !== undefined;

/** `work/<yyyy>/<id>/`. Throws for something that is not an id. */
export function folderOf(id: string): string {
  const parsed = parseId(id);
  if (!parsed) throw new Error("not a work item id");
  return `work/${parsed.year}/${id}/`;
}

export const documentPathOf = (id: string): string => `${folderOf(id)}intent.md`;
export const branchOf = (id: string): string => {
  folderOf(id);
  return `work/${id}`;
};

/** The id a branch name stands for, or undefined when it is not a work item's branch. */
export function idOfBranch(branch: string): string | undefined {
  const id = branch.startsWith("work/") ? branch.slice("work/".length) : undefined;
  return id !== undefined && isWorkId(id) ? id : undefined;
}

/** The id of a document listed inside the `work` folder's own tree (`<yyyy>/<id>/intent.md`), or undefined. */
export function idOfTreePath(path: string): string | undefined {
  const match = TREE_PATH.exec(path);
  const id = match?.[2];
  return match && id !== undefined && parseId(id)?.year === match[1] ? id : undefined;
}

const refPath = (ref: string): string => ref.split("/").map(encodeURIComponent).join("/");

/** The pull request's page on GitHub. */
export const pullUrl = (repo: string, number: number): string => `https://github.com/${repoPath(repo)}/pull/${number}`;

/** The document's page on GitHub at `ref` (a branch name). */
export const documentUrl = (repo: string, ref: string, id: string): string => `https://github.com/${repoPath(repo)}/blob/${refPath(ref)}/${documentPathOf(id)}`;

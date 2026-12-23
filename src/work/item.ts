import { sameLogin } from "../github/address.js";
import { COMMIT, type GitHubSource } from "../github/client.js";
import type { MergeMethod } from "../github/repos.js";
import type { TeamNow } from "../team/shared.js";
import type { WorkItem } from "./board.js";
import { MAX_HISTORY_TEXT, findDeclineComment, historyOf, lastSaver, type HistoryEntry } from "./history.js";
import { branchOf, documentPathOf, documentUrl, folderOf, isWorkId, parseId, pullUrl } from "./id.js";
import { readIntent, cleanTitle, type Intent } from "./intent.js";
import { fetchItemData, fetchTexts, type BlobRead, type PullData } from "./queries.js";
import { itemOf, latestRequests, newestFirst, ownersOf, peopleOf, pickPull, standingRequests, stateOf, type ActionId, type WorkState } from "./state.js";
import { cleanBlock, titleWords } from "./text.js";
import { SOMEONE, declineReasonOf } from "./words.js";

export type { ActionId } from "./state.js";

interface RequestedChanges {
  by: string;
  at: string;
  text: string;
  commit?: string;
}

export interface ItemDetail extends WorkItem {
  team: TeamNow;
  intent: Intent;
  /** The document as GitHub holds it. Empty when `unreadable`. */
  text: string;
  /** The document's blob id: what a save or a decision must still find. */
  blob: string;
  /** The commit a decision is pinned to. */
  head?: string;
  /** The item's page on GitHub: its pull request, or its document while it has none and once it is accepted. */
  url: string;
  /**
   * While it is open, the changes product owners requested and have not approved since, the newest first: every one that
   * still stands, or, when none does, only the latest of those it was submitted again after. Empty when there is none.
   * `commit` is the version a request was made on.
   */
  requested: RequestedChanges[];
  /** The product owners whose request for changes still stands (see `standingRequests`), the newest request first: none once it was submitted again. */
  standing: string[];
  /** The document has changed since the latest request, `requested[0]`. */
  revised: boolean;
  /** The text the latest request was about, when it differs. */
  before?: string;
  history: HistoryEntry[];
  decided?: { by: string; at: string; productOwner: boolean; reason?: string };
  /** Not proven to touch only the item's folder. */
  strays: boolean;
  /** What else its open pull request changes in the item's folder, by path inside it. Accepting takes these in too. */
  otherFiles: string[];
  /** GitHub wants an approval it doesn't have yet. */
  needsApproval: boolean;
  mergeMethod: MergeMethod;
  /** The document is missing or too large for GitHub to send whole: it can only be opened on GitHub. */
  unreadable?: true;
}

const SAFE_CHANGES = new Set(["ADDED", "MODIFIED", "CHANGED", "DELETED"]);

/**
 * Whether the pull request may touch more than the item's folder. Only a list that GitHub gave whole (as many files
 * as `changedFiles` says, at least one), every path inside the folder and every change a plain add, edit or delete,
 * proves it does not: a rename or copy names only its new path and could have moved `team/team.yml`.
 */
export function straysOf(pull: Pick<PullData, "changedFiles" | "files"> | undefined, id: string): boolean {
  if (pull === undefined) return true;
  const folder = folderOf(id);
  const { files } = pull;
  const proven = files.length >= 1 && files.length === pull.changedFiles && files.every((file) => file.path.startsWith(folder) && SAFE_CHANGES.has(file.changeType));
  return !proven;
}

/** See `ItemDetail.otherFiles`. */
function otherFilesOf(pull: Pick<PullData, "files">, id: string): string[] {
  const folder = folderOf(id);
  return pull.files.filter((file) => file.path.startsWith(folder) && file.path !== documentPathOf(id)).map((file) => file.path.slice(folder.length));
}

function mergeMethodOf(methods: { squash: boolean; merge: boolean; rebase: boolean }): MergeMethod {
  if (methods.squash) return "squash";
  if (methods.merge) return "merge";
  return methods.rebase ? "rebase" : "merge";
}

const textOf = (read: BlobRead): string => (read.kind === "text" ? read.text : "");
const blobOf = (read: BlobRead): string => (read.kind === "none" ? "" : read.oid);

/** See `ItemDetail.requested`. A request no longer stands once its author is asked to look again, but the latest still says what was asked. */
function requestsOn(pull: PullData, isProductOwner: (login: string) => boolean): RequestedChanges[] {
  const standing = newestFirst(standingRequests(pull, isProductOwner));
  const asked = standing.length > 0 ? standing : newestFirst(latestRequests(pull.reviews, isProductOwner)).slice(0, 1);
  return asked.map((review) => ({ by: review.login, at: review.at, text: cleanBlock(review.body), ...(review.commit !== undefined ? { commit: review.commit } : {}) }));
}

/** See `ItemDetail.url`. What was accepted is read in its document; anything else that was submitted, where people talk about it. */
function urlOf(id: string, team: TeamNow, o: { state: WorkState; onMain: boolean; pull: PullData | undefined }): string {
  if (o.state === "accepted" && o.onMain) return documentUrl(team.repo, team.mainBranch, id);
  return o.pull === undefined ? documentUrl(team.repo, branchOf(id), id) : pullUrl(team.repo, o.pull.number);
}

type Revision = Pick<ItemDetail, "revised" | "before">;

/** Whether the document now, `blob` at `head`, is another than the one changes were requested on at `commit`, and how that one read. */
async function revisionSince(src: GitHubSource, id: string, commit: string | undefined, now: { head: string | undefined; blob: string }): Promise<Revision> {
  if (commit === undefined || now.head === undefined || commit === now.head) return { revised: false };
  const then = COMMIT.test(commit) ? (await fetchTexts(src, [{ at: commit, path: documentPathOf(id) }])).texts[0] : undefined;
  if (then !== undefined && blobOf(then) === now.blob) return { revised: false };
  return { revised: true, ...(then?.kind === "text" ? { before: then.text } : {}) };
}

/**
 * Everything GitHub says of one work item, read live, or undefined when GitHub holds nothing for it: no branch, no
 * document on the main branch and no pull request of its own (a declined one counts). An id that is not an id is
 * nothing. A document too large for GitHub to send whole makes the item `unreadable`, not an error.
 */
export async function fetchItem(src: GitHubSource, id: string): Promise<ItemDetail | undefined> {
  if (!isWorkId(id)) return undefined;
  const data = await fetchItemData(src, id);
  const { team } = data;
  const own = data.pulls.filter((pull) => itemOf(pull, team.mainBranch) === id);
  const pull = pickPull(own);
  const onMain = data.onMain.kind !== "none";
  if (data.ref === undefined && !onMain && pull === undefined) return undefined;

  const owner = ownersOf(team);
  const state = stateOf({ onMain, ...(pull !== undefined ? { pull } : {}) }, owner);

  let source: BlobRead = { kind: "none" };
  if (state === "accepted" && onMain) source = data.onMain;
  else if (data.ref !== undefined) source = data.onBranch;
  else if (onMain) source = data.onMain;
  else if (pull !== undefined && COMMIT.test(pull.headOid)) source = (await fetchTexts(src, [{ at: pull.headOid, path: documentPathOf(id) }])).texts[0] ?? source;
  const text = textOf(source);
  const unreadable = source.kind !== "text";

  const parsed = unreadable ? undefined : readIntent(text);
  const intent: Intent = parsed ?? { version: 1, title: cleanTitle(pull?.title ?? id.slice(11).replace(/-/g, " ")), domains: [], body: text };
  const open = pull?.state === "OPEN" ? pull : undefined;
  const head = open?.headOid ?? data.ref?.oid ?? pull?.headOid;
  const blob = blobOf(source);

  const requested = open === undefined ? [] : requestsOn(open, owner);
  const revision: Revision = unreadable ? { revised: false } : await revisionSince(src, id, requested[0]?.commit, { head, blob });

  const reason = pull === undefined ? undefined : findDeclineComment(pull);
  let decided: ItemDetail["decided"];
  if (pull?.state === "MERGED") {
    decided = { by: pull.mergedBy ?? SOMEONE, at: pull.mergedAt ?? pull.updatedAt, productOwner: pull.mergedBy !== undefined && owner(pull.mergedBy) };
  } else if (pull?.state === "CLOSED" && state === "declined") {
    const by = pull.closedBy?.login;
    const text = reason === undefined ? undefined : declineReasonOf(reason.body);
    decided = {
      by: by ?? SOMEONE,
      at: pull.closedBy?.at ?? pull.closedAt ?? pull.updatedAt,
      productOwner: by !== undefined && owner(by),
      ...(text !== undefined && text !== "" ? { reason: cleanBlock(text, MAX_HISTORY_TEXT) } : {}),
    };
  }

  const day = `${parseId(id)!.day}T00:00:00Z`;
  return {
    id,
    title: titleWords(intent.title),
    author: pull !== undefined ? (pull.author ?? SOMEONE) : (intent.askedBy ?? SOMEONE),
    state,
    ...peopleOf(state, pull, team),
    created: pull?.createdAt ?? day,
    updated: pull?.updatedAt ?? data.ref?.date ?? day,
    ...(pull !== undefined ? { pull: pull.number } : {}),
    comments: pull?.comments ?? 0,
    team,
    intent,
    text,
    blob,
    ...(head !== undefined ? { head } : {}),
    url: urlOf(id, team, { state, onMain, pull }),
    requested,
    standing: open === undefined ? [] : newestFirst(standingRequests(open, owner)).map((review) => review.login),
    ...revision,
    history: historyOf(pull, reason, owner),
    ...(decided !== undefined ? { decided } : {}),
    strays: straysOf(pull, id),
    otherFiles: open === undefined ? [] : otherFilesOf(open, id),
    needsApproval: open !== undefined && (open.reviewDecision === "REVIEW_REQUIRED" || open.reviewDecision === "CHANGES_REQUESTED"),
    mergeMethod: mergeMethodOf(data.methods),
    ...(unreadable ? { unreadable: true as const } : {}),
  };
}

/**
 * What a person can do with an item, by state, role and whether it is theirs. A product owner decides what is waiting
 * (but cannot request changes on their own: GitHub refuses it), a person who is not one can only ask; someone's draft
 * is theirs to submit; an intent that needs revision can be submitted again once it is revised, unless the product
 * owner whose request is the only one standing made the revision themselves (`savedBy`, by default whoever made the
 * latest): nobody is left to look again, so they accept it at once. `ask` is Ask Agent, which works on a draft too;
 * asking a teammate to look (`askToLook`) is no button and does not.
 */
export function actionsFor(item: ItemDetail, savedBy: string | undefined = lastSaver(item.history)): ActionId[] {
  const tail: ActionId[] = ["github", "close"];
  if (item.unreadable === true) return tail;
  const { login, productOwner: owner } = item.team;
  const mine = sameLogin(item.author, login);
  switch (item.state) {
    case "draft":
      if (!mine) return ["ask", "revise", ...tail];
      return owner ? ["accept", "revise", ...tail] : ["submit", "revise", ...tail];
    case "waiting":
      if (!owner) return ["ask", ...tail];
      return mine ? ["accept", "ask", "decline", ...tail] : ["accept", "request-changes", "ask", "decline", ...tail];
    case "needs-revision": {
      const rest: ActionId[] = owner ? ["revise", "ask", "decline", ...tail] : ["revise", "ask", ...tail];
      if (!item.revised) return rest;
      const fixedByRequester = owner && item.standing.every((who) => sameLogin(who, login)) && savedBy !== undefined && sameLogin(savedBy, login);
      return [fixedByRequester ? "accept" : "submit", ...rest];
    }
    default:
      return ["ask", ...tail];
  }
}

/**
 * The button a person takes an item further with: Submit or Accept. Someone else's draft, for one, gives them neither.
 * `savedBy` is as for `actionsFor`.
 */
export const nextFor = (item: ItemDetail, savedBy?: string): "submit" | "accept" | undefined =>
  actionsFor(item, savedBy).find((action) => action === "submit" || action === "accept");

/** The same once the item is revised, when it can be submitted again: by the person looking, who is the one about to save it. */
export const nextOnceRevised = (item: ItemDetail): "submit" | "accept" | undefined => nextFor({ ...item, revised: true }, item.team.login);

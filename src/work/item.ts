import { COMMIT, type GitHubSource } from "../github/client.js";
import type { MergeMethod } from "../github/repos.js";
import type { TeamNow } from "../team/shared.js";
import type { WorkItem } from "./board.js";
import { MAX_HISTORY_TEXT, findDeclineComment, historyOf, type HistoryEntry } from "./history.js";
import { branchOf, documentPathOf, documentUrl, folderOf, isWorkId, parseId, pullUrl } from "./id.js";
import { readIntent, cleanTitle, type Intent } from "./intent.js";
import { fetchItemData, fetchTexts, type BlobRead, type PullData } from "./queries.js";
import { itemOf, ownersOf, pickPull, sameLogin, standingRequests, stateOf, type ActionId } from "./state.js";
import { cleanBlock, titleWords } from "./text.js";
import { SOMEONE, declineReasonOf } from "./words.js";

export type { ActionId } from "./state.js";

export interface ItemDetail extends WorkItem {
  team: TeamNow;
  intent: Intent;
  /** The document as GitHub holds it. Empty when `unreadable`. */
  text: string;
  /** The document's blob id: what a save or a decision must still find. */
  blob: string;
  /** The commit a decision is pinned to. */
  head?: string;
  /** The item's page on GitHub. */
  url: string;
  /** The latest request for changes, while one stands; `commit` is the version it was made on. */
  requestedChanges?: { by: string; at: string; text: string; commit?: string };
  /** The product owners whose request for changes still stands (see `standingRequests`). */
  standing: string[];
  /** The document has changed since those changes were requested. */
  revised: boolean;
  /** The text the changes were requested on, when it differs. */
  before?: string;
  history: HistoryEntry[];
  decided?: { by: string; at: string; productOwner: boolean; reason?: string };
  /** Not proven to touch only the item's folder. */
  strays: boolean;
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

function mergeMethodOf(methods: { squash: boolean; merge: boolean; rebase: boolean }): MergeMethod {
  if (methods.squash) return "squash";
  if (methods.merge) return "merge";
  return methods.rebase ? "rebase" : "merge";
}

const textOf = (read: BlobRead): string => (read.kind === "text" ? read.text : "");
const blobOf = (read: BlobRead): string => (read.kind === "none" ? "" : read.oid);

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
  const reviews = pull?.reviews.map((review) => ({ ...review, login: review.login ?? "" })) ?? [];
  const state = stateOf({ onMain, ...(pull ? { pull: { state: pull.state, requested: pull.requested, reviews } } : {}) }, owner);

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

  const standing = open === undefined ? [] : standingRequests({ requested: open.requested, reviews }, owner);
  let latest: (typeof reviews)[number] | undefined;
  for (const review of standing) if (latest === undefined || review.at >= latest.at) latest = review;
  const requestedChanges: ItemDetail["requestedChanges"] =
    state === "needs-revision" && latest !== undefined
      ? { by: latest.login === "" ? SOMEONE : latest.login, at: latest.at, text: cleanBlock(latest.body), ...(latest.commit !== undefined ? { commit: latest.commit } : {}) }
      : undefined;

  let revised = false;
  let before: string | undefined;
  if (requestedChanges?.commit !== undefined && head !== undefined && requestedChanges.commit !== head && !unreadable) {
    const earlier = COMMIT.test(requestedChanges.commit) ? (await fetchTexts(src, [{ at: requestedChanges.commit, path: documentPathOf(id) }])).texts[0] : undefined;
    if (earlier === undefined || blobOf(earlier) !== blob) {
      revised = true;
      if (earlier?.kind === "text") before = earlier.text;
    }
  }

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
  const url = pull !== undefined ? pullUrl(team.repo, pull.number) : documentUrl(team.repo, data.ref !== undefined ? branchOf(id) : team.mainBranch, id);
  return {
    id,
    title: titleWords(intent.title),
    author: pull !== undefined ? (pull.author ?? SOMEONE) : (intent.askedBy ?? SOMEONE),
    state,
    created: pull?.createdAt ?? day,
    updated: pull?.updatedAt ?? data.ref?.date ?? day,
    ...(pull !== undefined ? { pull: pull.number } : {}),
    comments: pull?.comments ?? 0,
    team,
    intent,
    text,
    blob,
    ...(head !== undefined ? { head } : {}),
    url,
    ...(requestedChanges !== undefined ? { requestedChanges } : {}),
    standing: standing.map((review) => review.login),
    revised,
    ...(before !== undefined ? { before } : {}),
    history: historyOf(pull, reason),
    ...(decided !== undefined ? { decided } : {}),
    strays: straysOf(pull, id),
    needsApproval: open !== undefined && (open.reviewDecision === "REVIEW_REQUIRED" || open.reviewDecision === "CHANGES_REQUESTED"),
    mergeMethod: mergeMethodOf(data.methods),
    ...(unreadable ? { unreadable: true as const } : {}),
  };
}

/**
 * What a person can do with an item, by state, role and whether it is theirs. A product owner decides what is waiting
 * (but cannot request changes on their own: GitHub refuses it), a person who is not one can only ask; someone's draft
 * is theirs to submit; an intent that needs revision can be submitted again once it is revised. `ask` is offered on a
 * draft but the asking itself refuses one: there is nothing to comment on yet.
 */
export function actionsFor(item: ItemDetail): ActionId[] {
  const tail: ActionId[] = ["github", "close"];
  if (item.unreadable === true) return tail;
  const owner = item.team.productOwner;
  const mine = sameLogin(item.author, item.team.login);
  switch (item.state) {
    case "draft":
      if (!mine) return ["ask", "revise", ...tail];
      return owner ? ["accept", "revise", ...tail] : ["submit", "revise", ...tail];
    case "waiting":
      if (!owner) return ["ask", ...tail];
      return mine ? ["accept", "ask", "decline", ...tail] : ["accept", "request-changes", "ask", "decline", ...tail];
    case "needs-revision": {
      const rest: ActionId[] = owner ? ["revise", "ask", "decline", ...tail] : ["revise", "ask", ...tail];
      return item.revised ? ["submit", ...rest] : rest;
    }
    default:
      return ["ask", ...tail];
  }
}

/**
 * The button a person takes an item further with once it is revised: Submit, or Accept on a product owner's own draft.
 * Someone else's draft gives them neither.
 */
export function nextOnceRevised(item: ItemDetail): "submit" | "accept" | undefined {
  return actionsFor({ ...item, revised: true }).find((action) => action === "submit" || action === "accept");
}

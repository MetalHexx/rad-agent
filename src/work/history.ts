import type { CommentData, PullData } from "./queries.js";
import { sameLogin } from "./state.js";
import { cleanBlock } from "./text.js";
import { SOMEONE, declineReasonOf } from "./words.js";

/** One thing that happened to a work item. */
export interface HistoryEntry {
  who: string;
  at: string;
  what: "asked" | "requested changes" | "approved" | "commented" | "accepted" | "declined";
  text?: string;
}

/** The most characters kept of what someone wrote along the way. */
export const MAX_HISTORY_TEXT = 1000;

/**
 * What happened to an item, oldest first. `reason` is the comment that says why it was declined
 * (`findDeclineComment`): it is told with the decline, not as a comment of its own.
 */
export function historyOf(pull: PullData | undefined, reason: CommentData | undefined): HistoryEntry[] {
  if (pull === undefined) return [];
  const rows: HistoryEntry[] = [{ who: pull.author ?? SOMEONE, at: pull.createdAt, what: "asked" }];
  const add = (who: string | undefined, at: string, what: HistoryEntry["what"], body?: string): void => {
    const text = body === undefined ? "" : cleanBlock(body, MAX_HISTORY_TEXT);
    rows.push({ who: who ?? SOMEONE, at, what, ...(text !== "" ? { text } : {}) });
  };
  for (const review of pull.reviews) {
    if (review.state === "CHANGES_REQUESTED") add(review.login, review.at, "requested changes", review.body);
    else if (review.state === "APPROVED") add(review.login, review.at, "approved", review.body);
    else if (review.state === "COMMENTED" && cleanBlock(review.body) !== "") add(review.login, review.at, "commented", review.body);
  }
  for (const comment of pull.commentList) if (comment !== reason && cleanBlock(comment.body) !== "") add(comment.login, comment.at, "commented", comment.body);
  if (pull.state === "MERGED") add(pull.mergedBy, pull.mergedAt ?? pull.updatedAt, "accepted");
  if (pull.state === "CLOSED") add(pull.closedBy?.login, pull.closedBy?.at ?? pull.closedAt ?? pull.updatedAt, "declined", reason === undefined ? undefined : declineReasonOf(reason.body));
  return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The `Declined: <reason>` comment the person who closed the pull request left just before closing it. */
export function findDeclineComment(pull: PullData): CommentData | undefined {
  const closer = pull.closedBy?.login;
  if (pull.state !== "CLOSED" || closer === undefined) return undefined;
  const closedAt = pull.closedBy?.at ?? pull.closedAt ?? "";
  return [...pull.commentList].reverse().find((comment) => comment.login !== undefined && sameLogin(comment.login, closer) && comment.at <= closedAt && declineReasonOf(comment.body) !== undefined);
}

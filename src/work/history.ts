import { sameLogin } from "../github/address.js";
import type { AskData, CommentData, PullData, ReviewData } from "./queries.js";
import { latestRequests } from "./state.js";
import { cleanBlock } from "./text.js";
import { SOMEONE, declineReasonOf } from "./words.js";

interface Happened {
  who: string;
  at: string;
  text?: string;
}
interface AskedToLook extends Happened {
  what: "asked to look";
  /** Everyone asked in one go, at least one. */
  asked: string[];
}
export interface Did extends Happened {
  what: "submitted" | "revised" | "submitted again" | "requested changes" | "approved" | "commented" | "dismissed" | "accepted" | "declined";
}

/** One thing that happened to a work item. `didWords` says it in words. */
export type HistoryEntry = Did | AskedToLook;

/** The most characters kept of what someone wrote along the way. Once an intent is decided, nothing else says what was asked of it. */
export const MAX_HISTORY_TEXT = 6000;
/** On a line of its own, so that a list of changes that was cut can't pass for a whole one. */
const CUT = "\n...";

/** How far apart two things one person did can be and still be one act to them: GitHub records every step on its own. */
const CLOSE_MS = 5 * 60 * 1000;

const oneAct = (a: Happened, b: Happened): boolean => sameLogin(a.who, b.who) && Math.abs(Date.parse(a.at) - Date.parse(b.at)) <= CLOSE_MS;

function did(what: Did["what"], login: string | undefined, at: string, body = ""): Did {
  const text = cleanBlock(body, MAX_HISTORY_TEXT, CUT);
  return { who: login ?? SOMEONE, at, what, ...(text !== "" ? { text } : {}) };
}

/** The saves made once it was submitted. A commit that only brings another branch in is not one. */
export const revisions = (pull: Pick<PullData, "createdAt" | "commits">): Did[] =>
  pull.commits.filter((commit) => !commit.merge && commit.at > pull.createdAt).map((commit) => did("revised", commit.login, commit.at));

/** Saves in a row by one person are one revision, told when the last was made. `story` is in order. */
export const foldRevisions = (story: readonly HistoryEntry[]): HistoryEntry[] =>
  story.filter((entry, index) => {
    const next = story[index + 1];
    return entry.what !== "revised" || next?.what !== "revised" || !sameLogin(entry.who, next.who);
  });

/** Who made the latest revision, or nobody when it was not revised since it was submitted. Saves by two people are never folded into one. */
export const lastSaver = (history: readonly HistoryEntry[]): string | undefined => history.findLast((entry) => entry.what === "revised")?.who;

type Owners = (login: string) => boolean;

/** The request for changes a review request answers: the last thing the product owner who is asked had decided by then. */
function requestAnswered(ask: AskData, reviews: readonly ReviewData[], isProductOwner: Owners): ReviewData | undefined {
  const { asked } = ask;
  if (asked === undefined) return undefined;
  const before = reviews.filter((review) => review.at < ask.at);
  return latestRequests(before, (login) => sameLogin(login, asked) && isProductOwner(login))[0];
}

/**
 * Each time it was submitted again: a product owner who had requested changes was asked for another review. Several
 * asked close together are one submission, unless one of them requested changes since: then it is the next round.
 */
export function resubmissions(pull: Pick<PullData, "asks" | "reviews">, isProductOwner: Owners): Did[] {
  const found: Did[] = [];
  for (const ask of pull.asks) {
    const request = requestAnswered(ask, pull.reviews, isProductOwner);
    if (request === undefined) continue;
    const again = did("submitted again", ask.login, ask.at);
    if (!found.some((earlier) => oneAct(earlier, again) && request.at < earlier.at)) found.push(again);
  }
  return found;
}

/**
 * Who was asked to take a look, the ones asked close together as one entry. A request that is part of submitting adds
 * nothing: one that makes it a resubmission, or one to a product owner close to one of the `submissions`.
 */
export function looks(pull: Pick<PullData, "asks" | "reviews">, submissions: readonly Did[], isProductOwner: Owners): AskedToLook[] {
  const found: AskedToLook[] = [];
  for (const ask of pull.asks) {
    if (requestAnswered(ask, pull.reviews, isProductOwner) !== undefined) continue;
    const name = ask.asked ?? SOMEONE;
    const look: AskedToLook = { who: ask.login ?? SOMEONE, at: ask.at, what: "asked to look", asked: [name] };
    if (isProductOwner(name) && submissions.some((submission) => oneAct(submission, look))) continue;
    const same = found.find((earlier) => oneAct(earlier, look));
    if (same === undefined) found.push(look);
    else if (!same.asked.some((login) => sameLogin(login, name))) same.asked.push(name);
  }
  return found;
}

/** GitHub writes that a review was dismissed over what it was, and keeps its text. */
const REVIEWS: ReadonlyMap<string, Did["what"]> = new Map([
  ["DISMISSED", "dismissed"],
  ["CHANGES_REQUESTED", "requested changes"],
  ["APPROVED", "approved"],
  ["COMMENTED", "commented"],
]);

const reviewed = (reviews: readonly ReviewData[]): Did[] =>
  reviews.flatMap((review) => {
    const what = REVIEWS.get(review.state);
    return what === undefined ? [] : [did(what, review.login, review.at, review.body)];
  });

/** How it ended; undefined while it is open. */
function endingOf(pull: PullData, reason: CommentData | undefined): Did | undefined {
  if (pull.state === "MERGED") return did("accepted", pull.mergedBy, pull.mergedAt ?? pull.updatedAt);
  if (pull.state === "CLOSED") return did("declined", pull.closedBy?.login, pull.closedBy?.at ?? pull.closedAt ?? pull.updatedAt, reason === undefined ? undefined : declineReasonOf(reason.body));
  return undefined;
}

/** An approval without a word by the person who accepted it right after: GitHub can want one first, so it is part of accepting. */
export const approvedToAccept = (entry: HistoryEntry, ending: Did | undefined): boolean =>
  ending?.what === "accepted" && entry.what === "approved" && entry.text === undefined && entry.at <= ending.at && oneAct(entry, ending);

/**
 * What happened to an item, oldest first. `reason` is the comment that says why it was declined
 * (`findDeclineComment`): it is told with the decline, not as a comment of its own.
 */
export function historyOf(pull: PullData | undefined, reason: CommentData | undefined, isProductOwner: Owners): HistoryEntry[] {
  if (pull === undefined) return [];
  const submitted = did("submitted", pull.author, pull.createdAt);
  const again = resubmissions(pull, isProductOwner);
  const ending = endingOf(pull, reason);
  const said = pull.commentList.filter((comment) => comment !== reason).map((comment) => did("commented", comment.login, comment.at, comment.body));
  const story: HistoryEntry[] = [
    submitted,
    ...revisions(pull),
    ...again,
    ...looks(pull, [submitted, ...again], isProductOwner),
    ...reviewed(pull.reviews),
    ...said,
    ...(ending !== undefined ? [ending] : []),
  ];
  const told = story.filter((entry) => !(entry.what === "commented" && entry.text === undefined) && !approvedToAccept(entry, ending));
  return foldRevisions(told.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)));
}

/** The `Declined: <reason>` comment the person who closed the pull request left just before closing it. */
export function findDeclineComment(pull: PullData): CommentData | undefined {
  const closer = pull.closedBy?.login;
  if (pull.state !== "CLOSED" || closer === undefined) return undefined;
  const closedAt = pull.closedBy?.at ?? pull.closedAt ?? "";
  return [...pull.commentList].reverse().find((comment) => comment.login !== undefined && sameLogin(comment.login, closer) && comment.at <= closedAt && declineReasonOf(comment.body) !== undefined);
}

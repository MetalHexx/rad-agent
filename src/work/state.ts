import { sameLogin } from "../github/address.js";
import type { TeamNow } from "../team/shared.js";
import { isProductOwner as listedAsOwner, productOwners } from "../team/team-file.js";
import { idOfBranch } from "./id.js";

const STATES = ["draft", "waiting", "needs-revision", "accepted", "declined"] as const;
export type WorkState = (typeof STATES)[number];
export const isState = (value: string): value is WorkState => (STATES as readonly string[]).includes(value);

/** What a person can do with a work item. */
export type ActionId = "accept" | "submit" | "request-changes" | "ask" | "decline" | "revise" | "github" | "close";

/** The actions the agent takes on with the person, once they chose them. */
export type HandedOver = Extract<ActionId, "ask" | "request-changes" | "revise">;

/** The actions that rest on what the person read, and are refused when it is another text by then. */
export type Decision = Extract<ActionId, "accept" | "submit" | "request-changes" | "decline">;

/** What of a review decides where an item stands. A deleted account's has no login. */
interface Reviewed {
  login?: string;
  state: string;
  at: string;
}

/** A review of a pull request that someone was asked for. A deleted account's has no login. */
interface Asked {
  asked?: string;
  at: string;
}

/** What of a pull request says whether a request for changes stands. */
interface Reviewing<T extends Reviewed = Reviewed> {
  /** Who GitHub still waits for a review from. */
  requested: readonly string[];
  /** Every time someone was asked for one. */
  asks: readonly Asked[];
  reviews: readonly T[];
}

/** What GitHub shows of one work item: whether its document is on the main branch, and its pull request if it has one. */
export interface ItemOnGitHub {
  onMain: boolean;
  pull?: Reviewing & { state: "OPEN" | "CLOSED" | "MERGED" };
}

/** Who counts as a product owner, by the team file as it reads now; with no readable file, nobody does. */
export const ownersOf =
  (team: TeamNow) =>
  (login: string): boolean =>
    team.file.kind === "ok" && listedAsOwner(team.file.team, login);

/** The product owners but `except`, each once, in the team file's order. */
export function ownersExcept(team: TeamNow, except: readonly string[]): string[] {
  if (team.file.kind !== "ok") return [];
  const seen = new Set(except.map((login) => login.toLowerCase()));
  const logins: string[] = [];
  for (const member of productOwners(team.file.team)) {
    if (seen.has(member.github.toLowerCase())) continue;
    seen.add(member.github.toLowerCase());
    logins.push(member.github);
  }
  return logins;
}

const hasLogin = <T extends Reviewed>(review: T): review is T & { login: string } => review.login !== undefined;

/** What each product owner decided last, when that is a request for changes, whether or not it was submitted again since. A plain comment decides nothing. */
export function latestRequests<T extends Reviewed>(reviews: readonly T[], isProductOwner: (login: string) => boolean): Array<T & { login: string }> {
  const latest = new Map<string, T & { login: string }>();
  for (const review of reviews) {
    if (!hasLogin(review) || review.state === "COMMENTED" || review.state === "PENDING" || !isProductOwner(review.login)) continue;
    const key = review.login.toLowerCase();
    const have = latest.get(key);
    if (have === undefined || review.at >= have.at) latest.set(key, review);
  }
  return [...latest.values()].filter((review) => review.state === "CHANGES_REQUESTED");
}

/**
 * The requests for changes that still stand: the person has not been asked to look again since. Being asked now is not
 * enough to go by, because GitHub stops waiting for someone as soon as they write anything, a question too.
 */
export function standingRequests<T extends Reviewed>({ requested, asks, reviews }: Reviewing<T>, isProductOwner: (login: string) => boolean): Array<T & { login: string }> {
  const askedSince = ({ login, at }: T & { login: string }): boolean =>
    requested.some((name) => sameLogin(name, login)) || asks.some((ask) => ask.asked !== undefined && sameLogin(ask.asked, login) && ask.at > at);
  return latestRequests(reviews, isProductOwner).filter((review) => !askedSince(review));
}

/**
 * Where a work item stands, decided in this one place. An open pull request is `needs-revision` while a request for
 * changes stands (see `standingRequests`), otherwise `waiting`. A merged one, or a document on the main branch with
 * no open pull request, is `accepted`; a closed one `declined`; only a branch, `draft`.
 */
export function stateOf(item: ItemOnGitHub, isProductOwner: (login: string) => boolean): WorkState {
  const pull = item.pull;
  if (pull?.state === "OPEN") return standingRequests(pull, isProductOwner).length > 0 ? "needs-revision" : "waiting";
  if (pull?.state === "MERGED" || item.onMain) return "accepted";
  if (pull?.state === "CLOSED") return "declined";
  return "draft";
}

/** The latest of some reviews. */
export const latestOf = <T extends Reviewed>(reviews: readonly T[]): T | undefined =>
  reviews.reduce<T | undefined>((latest, review) => (latest === undefined || review.at >= latest.at ? review : latest), undefined);

/** Some reviews, the newest first. Of two made at the same time the one later in the list comes first, as `latestOf` takes it. */
export const newestFirst = <T extends Reviewed>(reviews: readonly T[]): T[] => [...reviews].reverse().sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1));

/** The people an item is with now. */
export interface ItemPeople {
  /** The product owners it waits for. Empty unless it is waiting, and when the team has none but its author. */
  waitingOn: string[];
  /** Who made the latest request for changes that still stands. */
  requestedBy?: string;
}

/**
 * The people an item in `state` is with, for a list row and for the item whole alike: a waiting one waits for the
 * product owners asked to look at it, or for all but its author when none was asked; one that needs revision has
 * someone who requested that.
 */
export function peopleOf(state: WorkState, pull: (Reviewing & { author?: string }) | undefined, team: TeamNow): ItemPeople {
  const isOwner = ownersOf(team);
  if (pull === undefined) return { waitingOn: [] };
  if (state === "waiting") {
    const asked = pull.requested.filter(isOwner);
    return { waitingOn: asked.length > 0 ? asked : ownersExcept(team, pull.author === undefined ? [] : [pull.author]) };
  }
  const request = state === "needs-revision" ? latestOf(standingRequests(pull, isOwner)) : undefined;
  return { waitingOn: [], ...(request !== undefined ? { requestedBy: request.login } : {}) };
}

/** The facts of a pull request that decide whether it is a work item's. */
export interface PullFacts {
  state: "OPEN" | "CLOSED" | "MERGED";
  number: number;
  isCrossRepository: boolean;
  headRefName: string;
  baseRefName: string;
}

/** The id of the work item a pull request belongs to; undefined for one from a fork, from another kind of branch or into another branch than the main one. */
export function itemOf(pull: PullFacts, mainBranch: string): string | undefined {
  if (pull.isCrossRepository || pull.baseRefName !== mainBranch) return undefined;
  return idOfBranch(pull.headRefName);
}

/** Of several pull requests for one branch, an open one, else the newest. */
export function pickPull<T extends Pick<PullFacts, "state" | "number">>(pulls: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const pull of pulls) {
    if (best === undefined) best = pull;
    else if ((pull.state === "OPEN") !== (best.state === "OPEN")) best = pull.state === "OPEN" ? pull : best;
    else if (pull.number > best.number) best = pull;
  }
  return best;
}

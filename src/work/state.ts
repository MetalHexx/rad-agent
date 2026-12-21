import type { TeamNow } from "../team/shared.js";
import { isProductOwner as listedAsOwner } from "../team/team-file.js";
import { idOfBranch } from "./id.js";

export type WorkState = "draft" | "waiting" | "needs-revision" | "accepted" | "declined";

/** What a person can do with a work item. */
export type ActionId = "accept" | "submit" | "request-changes" | "ask" | "decline" | "revise" | "github" | "close";

/** The actions the agent takes on with the person, once they chose them. */
export type HandedOver = Extract<ActionId, "ask" | "request-changes" | "revise">;

/** What GitHub shows of one work item: whether its document is on the main branch, and its pull request if it has one. */
export interface ItemOnGitHub {
  onMain: boolean;
  pull?: { state: "OPEN" | "CLOSED" | "MERGED"; requested: string[]; reviews: Array<{ login: string; state: string; at: string }> };
}

export const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Who counts as a product owner, by the team file as it reads now; with no readable file, nobody does. */
export const ownersOf =
  (team: TeamNow) =>
  (login: string): boolean =>
    team.file.kind === "ok" && listedAsOwner(team.file.team, login);

/**
 * The reviews that stand as a request for changes: each product owner's latest review that is not a plain comment,
 * when it asks for changes and that person has not been asked to look again.
 */
export function standingRequests<T extends { login: string; state: string; at: string }>(
  pull: { requested: readonly string[]; reviews: readonly T[] },
  isProductOwner: (login: string) => boolean,
): T[] {
  const latest = new Map<string, T>();
  for (const review of pull.reviews) {
    if (review.state === "COMMENTED" || review.state === "PENDING" || !isProductOwner(review.login)) continue;
    const key = review.login.toLowerCase();
    const have = latest.get(key);
    if (have === undefined || review.at >= have.at) latest.set(key, review);
  }
  const asked = new Set(pull.requested.map((login) => login.toLowerCase()));
  return [...latest].filter(([login, review]) => review.state === "CHANGES_REQUESTED" && !asked.has(login)).map(([, review]) => review);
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

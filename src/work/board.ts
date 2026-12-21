import { COMMIT, type GitHubSource } from "../github/client.js";
import type { TeamNow } from "../team/shared.js";
import { documentPathOf, isWorkId, parseId } from "./id.js";
import { readIntent } from "./intent.js";
import { fetchOpenPulls, fetchTexts, fetchWorkRefs, type PullData } from "./queries.js";
import { itemOf, ownersOf, sameLogin, stateOf, type WorkState } from "./state.js";
import { titleWords } from "./text.js";
import { SOMEONE } from "./words.js";

/** One row of a list. */
export interface WorkItem {
  id: string;
  title: string;
  author: string;
  state: WorkState;
  created: string;
  updated: string;
  pull?: number;
  comments: number;
}

export interface Board {
  team: TeamNow;
  /** Oldest first: for a product owner everything waiting, for anyone their own that need revision. */
  waitingForMe: WorkItem[];
  /** Newest change first: the other open ones, and the person's own drafts. */
  active: WorkItem[];
  /** How many open pull requests and work branches the limits left out. */
  more: number;
}

const byCreated = (a: WorkItem, b: WorkItem): number => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : 1);
const byUpdated = (a: WorkItem, b: WorkItem): number => (a.updated > b.updated ? -1 : a.updated < b.updated ? 1 : a.id < b.id ? 1 : -1);

/** The newest open pull request of each work item. */
function openItems(pulls: PullData[], team: TeamNow): Array<{ id: string; pull: PullData }> {
  const newest = new Map<string, PullData>();
  for (const pull of pulls) {
    const id = itemOf(pull, team.mainBranch);
    if (id !== undefined && (newest.get(id)?.number ?? 0) < pull.number) newest.set(id, pull);
  }
  return [...newest].map(([id, pull]) => ({ id, pull }));
}

/**
 * What waits for the person and what else is going on, read live: up to 100 open pull requests of work items in one
 * request and, unless `drafts` is false (the startup check), the work branches that have none in a second and their
 * documents, as the branch and the main branch hold them, in a third; the person's own drafts are listed. `more` counts the open pull requests the limit left out and, at most,
 * the work branches it left out that cannot belong to an open pull request.
 */
export async function fetchBoard(src: GitHubSource, o: { drafts?: boolean } = {}): Promise<Board> {
  const open = await fetchOpenPulls(src);
  const { team } = open;
  const owner = ownersOf(team);
  const items: WorkItem[] = openItems(open.pulls, team).map(({ id, pull }) => ({
    id,
    title: titleWords(pull.title),
    author: pull.author ?? SOMEONE,
    state: stateOf({ onMain: false, pull: { state: pull.state, requested: pull.requested, reviews: pull.reviews.map((review) => ({ ...review, login: review.login ?? "" })) } }, owner),
    created: pull.createdAt,
    updated: pull.updatedAt,
    pull: pull.number,
    comments: pull.comments,
  }));
  let more = Math.max(0, open.total - open.pulls.length);

  if (o.drafts !== false) {
    const taken = new Set(items.map((item) => item.id));
    const work = await fetchWorkRefs(src);
    more += Math.min(Math.max(0, work.total - work.refs.length), Math.max(0, work.total - open.total));
    const drafts = work.refs.filter((ref) => isWorkId(ref.name) && COMMIT.test(ref.oid) && ref.pulls === 0 && !taken.has(ref.name));
    const { texts } = await fetchTexts(
      src,
      drafts.flatMap((ref) => [
        { at: ref.oid, path: documentPathOf(ref.name) },
        { at: "HEAD", path: documentPathOf(ref.name) },
      ]),
    );
    drafts.forEach((ref, index) => {
      const [read, main] = [texts[2 * index], texts[2 * index + 1]];
      // A document that reached main without a pull request is accepted: no draft, and nothing left to list here.
      const state = stateOf({ onMain: main !== undefined && main.kind !== "none" }, owner);
      if (state !== "draft") return;
      const intent = read?.kind === "text" ? readIntent(read.text) : undefined;
      if (intent?.askedBy === undefined || !sameLogin(intent.askedBy, team.login)) return;
      const day = `${parseId(ref.name)!.day}T00:00:00Z`;
      items.push({ id: ref.name, title: titleWords(intent.title), author: intent.askedBy, state, created: day, updated: ref.date ?? day, comments: 0 });
    });
  }

  const mine = (item: WorkItem): boolean =>
    (team.productOwner && item.state === "waiting") || (item.state === "needs-revision" && sameLogin(item.author, team.login));
  return {
    team,
    waitingForMe: items.filter(mine).sort(byCreated),
    active: items.filter((item) => !mine(item)).sort(byUpdated),
    more,
  };
}

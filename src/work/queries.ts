import { badResponse, isCount, isRecord, type GitHubSource } from "../github/client.js";
import { graphql } from "../github/graphql.js";
import { TEAM_FIELDS, readTeamNow, repoVariables, type TeamNow } from "../team/shared.js";
import { branchOf, documentPathOf, idOfBranch } from "./id.js";
import type { PullFacts } from "./state.js";

/** The GraphQL GitHub is asked, and the readers that turn its answers into plain values (every shape is checked). */

const TEXTS_PER_REQUEST = 50;

/** How many of a pull request's newest reviews are read, the same for a list and for one item so the state agrees. */
const REVIEWS = 100;

/** How many of a pull request's newest commits, review requests and comments are read. */
const HISTORY = 50;

const REVIEW_REQUESTS = "reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }";
/** Who was asked for a review, and when. A list needs it as much as one item does: it says whether a request for changes was answered. */
const ASKS = `asks: timelineItems(last: ${HISTORY}, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } } } } }`;
const OWNER_AND_NAME = "$owner: String!, $name: String!";
const COMMIT = "target { oid ... on Commit { committedDate } }";

const withTeam = (name: string, variables: string, fields: string): string =>
  `query ${name}(${OWNER_AND_NAME}${variables}) {\n  viewer { login }\n  repository(owner: $owner, name: $name) {${TEAM_FIELDS}\n${fields}\n  }\n}`;

export const BOARD_PULLS = withTeam(
  "Board",
  "",
  `  pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: ASC }) {
    totalCount
    nodes {
      number title createdAt updatedAt state isCrossRepository headRefName headRefOid baseRefName
      author { login } comments { totalCount }
      ${REVIEW_REQUESTS}
      reviews(last: ${REVIEWS}) { nodes { author { login } state submittedAt } }
      ${ASKS}
    }
  }`,
);

// The prefix stops at `refs/heads/` because GitHub counts a ref's pull requests by the name it shows, without the prefix.
const BOARD_REFS = `query Board(${OWNER_AND_NAME}) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", query: "work/", first: 100, orderBy: { field: ALPHABETICAL, direction: DESC }) {
      totalCount
      nodes { name ${COMMIT} associatedPullRequests(first: 1) { totalCount } }
    }
  }
}`;

export const ITEM = withTeam(
  "Item",
  ", $ref: String!, $branch: String!, $branchText: String!, $mainText: String!",
  `  squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
  ref(qualifiedName: $ref) { ${COMMIT} }
  onBranch: object(expression: $branchText) { ... on Blob { oid text isTruncated } }
  onMain: object(expression: $mainText) { ... on Blob { oid text isTruncated } }
  pullRequests(headRefName: $branch, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) {
    nodes {
      number title state createdAt updatedAt closedAt mergedAt isCrossRepository headRefName headRefOid baseRefName changedFiles reviewDecision
      author { login } mergedBy { login }
      files(first: 20) { nodes { path changeType } }
      ${REVIEW_REQUESTS}
      reviews(last: ${REVIEWS}) { nodes { author { login } state submittedAt body commit { oid } } }
      comments(last: ${HISTORY}) { totalCount nodes { author { login } createdAt body } }
      commits(last: ${HISTORY}) { nodes { commit { committedDate parents(first: 1) { totalCount } author { user { login } } } } }
      ${ASKS}
      closing: timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { createdAt actor { login } } } }
    }
  }`,
);

const CLOSED = `query Closed(${OWNER_AND_NAME}, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: CLOSED, first: 100, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { number title createdAt closedAt isCrossRepository headRefName headRefOid baseRefName author { login } }
    }
  }
}`;

const AT = /^(?:HEAD|[0-9a-f]{40})$/;
const PATH = /^work\/\d{4}\/[a-z0-9-]+\/intent\.md$/;

/** One text to read: the document `path` as it is at `at` (`HEAD`, a commit, or a work item's branch). */
export interface TextAt {
  at: string;
  path: string;
}

/** One alias per text, and the work folder's tree when it is wanted. Only `HEAD`, a commit or a work item's branch, and a document path, can be asked for. */
function textsQuery(specs: readonly TextAt[], o: { work?: boolean } = {}): string {
  const fields = specs.map((spec, index) => {
    if (!(AT.test(spec.at) || idOfBranch(spec.at) !== undefined) || !PATH.test(spec.path)) throw new Error("not the address of a document");
    return `    t${index}: object(expression: ${JSON.stringify(`${spec.at}:${spec.path}`)}) { ... on Blob { oid text isTruncated } }`;
  });
  if (o.work === true) fields.push(`    work: object(expression: "HEAD:work") { ... on Tree { oid } }`);
  return `query Texts(${OWNER_AND_NAME}) {\n  repository(owner: $owner, name: $name) {\n${fields.join("\n")}\n  }\n}`;
}

// ---- reading answers -------------------------------------------------------------------------------------------------

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string") throw badResponse(what);
  return value;
};

/** The login of an author or actor; undefined for a deleted account. */
const loginOf = (actor: unknown): string | undefined => (isRecord(actor) && typeof actor.login === "string" && actor.login !== "" ? actor.login : undefined);

const fail = (what: string): never => {
  throw badResponse(what);
};

/** The nodes of a connection; a missing connection has none, and a node that is null (GitHub could not show it) is left out. */
const nodesOf = (list: unknown, what: string): Array<Record<string, unknown>> => {
  if (list === null || list === undefined) return [];
  if (!isRecord(list) || !Array.isArray(list.nodes)) throw badResponse(what);
  return (list.nodes as unknown[]).flatMap((node) => (node === null ? [] : isRecord(node) ? [node] : fail(what)));
};

export type BlobRead = { kind: "none" } | { kind: "truncated"; oid: string } | { kind: "text"; oid: string; text: string };

/** A file read by `object(expression: ...) { ... on Blob }`: null or something that is not a file is `none`, a partial text is `truncated`. */
function readBlob(value: unknown): BlobRead {
  if (!isRecord(value) || typeof value.oid !== "string") return { kind: "none" };
  if (value.isTruncated === true || typeof value.text !== "string") return { kind: "truncated", oid: value.oid };
  return { kind: "text", oid: value.oid, text: value.text };
}

export interface ReviewData {
  login?: string;
  state: string;
  at: string;
  body: string;
  commit?: string;
}
export interface CommentData {
  login?: string;
  at: string;
  body: string;
}
export interface CommitData {
  login?: string;
  at: string;
  /** It brings another branch in and changes nothing of its own. */
  merge: boolean;
}
/** Someone asked someone for a review. */
export interface AskData {
  login?: string;
  at: string;
  asked?: string;
}
export interface PullData extends PullFacts {
  title: string;
  createdAt: string;
  updatedAt: string;
  headOid: string;
  author?: string;
  comments: number;
  /** Logins asked to review; a team is left out. */
  requested: string[];
  /** Submitted reviews only. */
  reviews: ReviewData[];
  closedAt?: string;
  mergedAt?: string;
  mergedBy?: string;
  changedFiles: number;
  reviewDecision?: string;
  files: Array<{ path: string; changeType: string }>;
  commentList: CommentData[];
  /** Oldest first, like `asks`. Empty in a list: only `Item` asks for them. */
  commits: CommitData[];
  asks: AskData[];
  closedBy?: { login?: string; at: string };
}

function readCommit(node: Record<string, unknown>): CommitData {
  const what = "a commit";
  const { commit } = node;
  if (!isRecord(commit) || !isRecord(commit.parents) || !isCount(commit.parents.totalCount)) throw badResponse(what);
  const login = isRecord(commit.author) ? loginOf(commit.author.user) : undefined;
  return { ...(login !== undefined ? { login } : {}), at: text(commit.committedDate, what), merge: commit.parents.totalCount > 1 };
}

/** A review request; undefined for one to a team, which GitHub shows as `{}`. A deleted account is null. */
function readAsk(node: Record<string, unknown>): AskData | undefined {
  const login = loginOf(node.actor);
  const asked = loginOf(node.requestedReviewer);
  if (asked === undefined && isRecord(node.requestedReviewer)) return undefined;
  return { ...(login !== undefined ? { login } : {}), at: text(node.createdAt, "a review request"), ...(asked !== undefined ? { asked } : {}) };
}

function readPull(node: Record<string, unknown>): PullData {
  const what = "a pull request";
  const state = node.state;
  if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED") throw badResponse(what);
  if (!isCount(node.number) || typeof node.isCrossRepository !== "boolean") throw badResponse(what);
  const comments = isRecord(node.comments) ? node.comments : undefined;
  if (comments === undefined || !isCount(comments.totalCount)) throw badResponse(what);
  const author = loginOf(node.author);
  const mergedBy = loginOf(node.mergedBy);
  const closing = nodesOf(node.closing, what)[0];
  const closer = closing === undefined ? undefined : loginOf(closing.actor);
  return {
    state,
    number: node.number,
    isCrossRepository: node.isCrossRepository,
    headRefName: text(node.headRefName, what),
    baseRefName: text(node.baseRefName, what),
    headOid: text(node.headRefOid, what),
    title: text(node.title, what),
    createdAt: text(node.createdAt, what),
    updatedAt: text(node.updatedAt, what),
    ...(author !== undefined ? { author } : {}),
    comments: comments.totalCount,
    requested: nodesOf(node.reviewRequests, what).flatMap((request) => loginOf(request.requestedReviewer) ?? []),
    reviews: nodesOf(node.reviews, what).flatMap((review) => {
      if (typeof review.submittedAt !== "string") return [];
      const login = loginOf(review.author);
      const commit = isRecord(review.commit) && typeof review.commit.oid === "string" ? review.commit.oid : undefined;
      return [
        {
          ...(login !== undefined ? { login } : {}),
          state: text(review.state, what),
          at: review.submittedAt,
          body: typeof review.body === "string" ? review.body : "",
          ...(commit !== undefined ? { commit } : {}),
        },
      ];
    }),
    ...(typeof node.closedAt === "string" ? { closedAt: node.closedAt } : {}),
    ...(typeof node.mergedAt === "string" ? { mergedAt: node.mergedAt } : {}),
    ...(mergedBy !== undefined ? { mergedBy } : {}),
    changedFiles: isCount(node.changedFiles) ? node.changedFiles : 0,
    ...(typeof node.reviewDecision === "string" ? { reviewDecision: node.reviewDecision } : {}),
    files: nodesOf(node.files, what).map((file) => ({ path: text(file.path, what), changeType: text(file.changeType, what) })),
    // Only `Item` asks for the comments themselves and the commits: the Board asks for the count of comments and nothing
    // of the rest, and a pull request with no list has none.
    commentList: (comments.nodes === undefined ? [] : nodesOf(comments, what)).map((comment) => {
      const login = loginOf(comment.author);
      return { ...(login !== undefined ? { login } : {}), at: text(comment.createdAt, what), body: typeof comment.body === "string" ? comment.body : "" };
    }),
    commits: nodesOf(node.commits, what).map(readCommit),
    asks: nodesOf(node.asks, what).flatMap((ask) => readAsk(ask) ?? []),
    ...(closing !== undefined && typeof closing.createdAt === "string" ? { closedBy: { ...(closer !== undefined ? { login: closer } : {}), at: closing.createdAt } } : {}),
  };
}

const repositoryOf = (data: Record<string, unknown>): Record<string, unknown> => (isRecord(data.repository) ? data.repository : fail("the repo"));

/** The first 100 open pull requests, oldest first, and how many there are in all. */
export async function fetchOpenPulls(src: GitHubSource): Promise<{ team: TeamNow; pulls: PullData[]; total: number }> {
  const data = await graphql(src, { name: "Board", query: BOARD_PULLS, variables: repoVariables(src) });
  const list = repositoryOf(data).pullRequests;
  if (!isRecord(list) || !isCount(list.totalCount)) throw badResponse("the open pull requests");
  return { team: readTeamNow(data), pulls: nodesOf(list, "the open pull requests").map(readPull), total: list.totalCount };
}

export interface RefData {
  /** The work item the branch belongs to. */
  id: string;
  oid: string;
  date?: string;
  /** How many pull requests were ever opened from it, whatever became of them. */
  pulls: number;
}

/**
 * The first 100 work items' branches, the newest names first, and how many there are at most. GitHub finds `work/`
 * anywhere in a name, so other branches come along: the ones seen are left out of both, the ones past the 100 can't be.
 */
export async function fetchWorkRefs(src: GitHubSource): Promise<{ refs: RefData[]; total: number }> {
  const data = await graphql(src, { name: "Board", query: BOARD_REFS, variables: repoVariables(src) });
  const list = repositoryOf(data).refs;
  if (!isRecord(list) || !isCount(list.totalCount)) throw badResponse("the work branches");
  const nodes = nodesOf(list, "the work branches");
  const refs = nodes.flatMap((node): RefData[] => {
    const target = isRecord(node.target) ? node.target : undefined;
    const associated = isRecord(node.associatedPullRequests) ? node.associatedPullRequests : undefined;
    if (typeof node.name !== "string" || typeof target?.oid !== "string" || !isCount(associated?.totalCount)) throw badResponse("the work branches");
    const id = idOfBranch(node.name);
    return id === undefined ? [] : [{ id, oid: target.oid, ...(typeof target.committedDate === "string" ? { date: target.committedDate } : {}), pulls: associated.totalCount }];
  });
  return { refs, total: list.totalCount - (nodes.length - refs.length) };
}

export interface ItemData {
  team: TeamNow;
  methods: { squash: boolean; merge: boolean; rebase: boolean };
  /** The branch's head commit, when the branch exists. */
  ref?: { oid: string; date?: string };
  onBranch: BlobRead;
  onMain: BlobRead;
  /** Newest first. */
  pulls: PullData[];
}

/** Everything GitHub says about the work item `id`, in one request. `id` must already be a valid id. */
export async function fetchItemData(src: GitHubSource, id: string): Promise<ItemData> {
  const path = documentPathOf(id);
  const branch = branchOf(id);
  const data = await graphql(src, {
    name: "Item",
    query: ITEM,
    variables: { ...repoVariables(src), ref: `refs/heads/${branch}`, branch, branchText: `${branch}:${path}`, mainText: `HEAD:${path}` },
  });
  const repository = repositoryOf(data);
  const ref = isRecord(repository.ref) && isRecord(repository.ref.target) ? repository.ref.target : undefined;
  if (ref !== undefined && typeof ref.oid !== "string") throw badResponse("the branch");
  return {
    team: readTeamNow(data),
    methods: { squash: repository.squashMergeAllowed === true, merge: repository.mergeCommitAllowed === true, rebase: repository.rebaseMergeAllowed === true },
    ...(ref !== undefined ? { ref: { oid: ref.oid as string, ...(typeof ref.committedDate === "string" ? { date: ref.committedDate } : {}) } } : {}),
    onBranch: readBlob(repository.onBranch),
    onMain: readBlob(repository.onMain),
    pulls: nodesOf(repository.pullRequests, "the pull requests").map(readPull),
  };
}

export interface ClosedPull extends PullFacts {
  title: string;
  createdAt: string;
  closedAt?: string;
  headOid: string;
  author?: string;
}

/** One page of closed (not merged) pull requests, newest first. `next` is the cursor of the following page. */
export async function fetchClosedPage(src: GitHubSource, cursor?: string): Promise<{ pulls: ClosedPull[]; next?: string }> {
  const data = await graphql(src, { name: "Closed", query: CLOSED, variables: { ...repoVariables(src), cursor: cursor ?? null } });
  const list = repositoryOf(data).pullRequests;
  const info = isRecord(list) && isRecord(list.pageInfo) ? list.pageInfo : undefined;
  if (info === undefined || typeof info.hasNextPage !== "boolean") throw badResponse("the closed pull requests");
  const pulls = nodesOf(list, "the closed pull requests").map((node): ClosedPull => {
    const what = "a closed pull request";
    if (!isCount(node.number) || typeof node.isCrossRepository !== "boolean") throw badResponse(what);
    const author = loginOf(node.author);
    return {
      state: "CLOSED",
      number: node.number,
      isCrossRepository: node.isCrossRepository,
      headRefName: text(node.headRefName, what),
      baseRefName: text(node.baseRefName, what),
      headOid: text(node.headRefOid, what),
      title: text(node.title, what),
      createdAt: text(node.createdAt, what),
      ...(typeof node.closedAt === "string" ? { closedAt: node.closedAt } : {}),
      ...(author !== undefined ? { author } : {}),
    };
  });
  return { pulls, ...(info.hasNextPage && typeof info.endCursor === "string" ? { next: info.endCursor } : {}) };
}

/**
 * Documents by address, `TEXTS_PER_REQUEST` to a request, in the order asked. With `work`, the id of the main branch's
 * `work` tree comes back too (undefined when there is no such folder).
 */
export async function fetchTexts(src: GitHubSource, specs: readonly TextAt[], o: { work?: boolean } = {}): Promise<{ texts: BlobRead[]; work?: string }> {
  const texts: BlobRead[] = [];
  let work: string | undefined;
  for (let from = 0; from === 0 || from < specs.length; from += TEXTS_PER_REQUEST) {
    const chunk = specs.slice(from, from + TEXTS_PER_REQUEST);
    const wantsTree = o.work === true && from === 0;
    if (chunk.length === 0 && !wantsTree) break;
    const data = await graphql(src, { name: "Texts", query: textsQuery(chunk, { work: wantsTree }), variables: repoVariables(src) });
    const repository = repositoryOf(data);
    chunk.forEach((_spec, index) => texts.push(readBlob(repository[`t${index}`])));
    if (wantsTree && isRecord(repository.work) && typeof repository.work.oid === "string") work = repository.work.oid;
  }
  return { texts, ...(work !== undefined ? { work } : {}) };
}

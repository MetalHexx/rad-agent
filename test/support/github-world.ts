import { createHash } from "node:crypto";
import type { FetchLike } from "../../src/github/client.js";

/**
 * An in-memory GitHub for the team's and the work items' tests: repos with branches, commits and files, pull requests
 * with reviews and review requests, and GraphQL by `operationName` (Team, Instructions, Board, Item, Closed, Texts).
 * It answers what the client's calls need, follows the rules that matter here (own approvals, stale blobs and heads,
 * missing approvals) and records every request. Timestamps come from a clock that moves one minute per event. A route
 * or operation it does not know answers 500 and is listed in `unexpected`, so a test fails loudly instead of passing
 * on a gap. Used as a `FetchLike`, or behind a local server in the integration tests.
 */

export interface WorldPull {
  number: number;
  title: string;
  body: string;
  author: string;
  head: string;
  base: string;
  state: "open" | "closed";
  merged: boolean;
  requested: string[];
  /** Every time someone was asked for a review; several asked in one call share a time, and someone still asked is not asked again. */
  asks: Array<{ by: string; who: string; at: string }>;
  reviews: Array<{ id: number; user: string; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"; commit: string; body: string; at: string }>;
  comments: Array<{ user: string; body: string; at: string }>;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  closedBy?: string;
  mergedAt?: string;
  mergedBy?: string;
  /** The head when it was last seen, for a branch that was deleted. */
  lastHead?: string;
  /** Set by a test: the pull request comes from a fork. */
  fork?: boolean;
  /** Set by a test: the author's account was deleted, so GraphQL shows null wherever they appear. */
  ghost?: boolean;
}

export interface WorldRepo {
  /** `owner/name` as created. */
  readonly name: string;
  isPrivate: boolean;
  /** Approving reviews a merge into the default branch needs. */
  approvals: number;
  /** The default branch takes no direct commits, only merged pull requests. */
  protectedMain: boolean;
  access: Record<string, "write" | "read">;
  /** How many more answers to the `git/*` calls are 409, as GitHub does for a moment after `auto_init`. */
  settling: number;
  /** How many more merges are answered 405 although nothing stops them, as GitHub does just after a pull request opens. */
  mergeNotReady: number;
  /** How many more reads of a work item list no files for its pull request, as GitHub does for a moment after one opens. */
  filesNotReady: number;
  /** The merge methods the repo allows. */
  allow: { squash: boolean; merge: boolean; rebase: boolean };
  /** Paths whose blob GraphQL reports as truncated, with no text. */
  truncated: Set<string>;
  /** Whether the tree listing says GitHub cut it short. */
  truncatedTrees: boolean;
  readonly pulls: WorldPull[];
  readonly defaultBranch: string | undefined;
  branches(): string[];
  head(branch: string): string | undefined;
  /** Files at the head of a branch (the default branch when omitted). */
  files(branch?: string): Record<string, string>;
  file(path: string, branch?: string): string | undefined;
  /** Commits on a branch's first-parent line. */
  commitCount(branch?: string): number;
  /** A commit made directly, to set a state up. */
  write(path: string, text: string, branch?: string): void;
  /** The default branch merged into `branch`, as "Update branch" on GitHub does: a commit with two parents. */
  updateBranch(branch: string): void;
}

export interface GitHubWorld {
  /** Who the next requests act as. */
  login: string;
  /** How many answers to `git/*` calls are 409 in a repo made through the API, as with `auto_init`. */
  settleNewRepos: number;
  requests: Array<{ method: string; path: string; operation?: string; body?: unknown }>;
  unexpected: string[];
  addUser(login: string): void;
  addOrg(name: string, o?: { canCreate?: boolean }): void;
  /** `files` given (even `{}`) makes a repo with a first commit; left out, the repo is empty. */
  addRepo(name: string, o?: { private?: boolean; files?: Record<string, string>; access?: Record<string, "write" | "read">; approvals?: number; protectedMain?: boolean }): WorldRepo;
  repo(name: string): WorldRepo;
  handle(method: string, path: string, body: unknown): { status: number; body: unknown };
  fetch: FetchLike;
}

type Answer = { status: number; body: unknown };
type Tree = Map<string, string>;
/** What a commit does to files: the new text of each, or null for one that goes. */
type Changes = Record<string, string | null>;
interface Commit {
  sha: string;
  /** The first is the line the commit was made on; a merge has the merged one second. */
  parents: string[];
  tree: string;
  message: string;
  author: string;
  date: string;
}

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");
const blobSha = (text: string): string => sha1(`blob ${Buffer.byteLength(text)}\0${text}`);
const ok = (body: unknown, status = 200): Answer => ({ status, body });
const refuse = (status: number, message: string): Answer => ({ status, body: { message } });
const notFound = (): Answer => refuse(404, "Not Found");

class RepoState implements WorldRepo {
  isPrivate: boolean;
  approvals = 0;
  protectedMain = false;
  access: Record<string, "write" | "read"> = {};
  settling = 0;
  mergeNotReady = 0;
  filesNotReady = 0;
  allow = { squash: true, merge: true, rebase: true };
  truncated = new Set<string>();
  truncatedTrees = false;
  pulls: WorldPull[] = [];
  defaultBranch: string | undefined;
  readonly blobs = new Map<string, string>();
  readonly trees = new Map<string, Tree>();
  readonly commits = new Map<string, Commit>();
  readonly refs = new Map<string, string>();
  /** The commit a branch was made from, so a merge applies only what the branch added. */
  readonly madeFrom = new Map<string, string>();
  private counter = 0;

  constructor(
    readonly name: string,
    private readonly owner: string,
    isPrivate: boolean,
    private readonly stamp: () => string,
  ) {
    this.isPrivate = isPrivate;
  }

  get ownerLogin(): string {
    return this.owner;
  }

  branches(): string[] {
    return [...this.refs.keys()];
  }
  head(branch: string): string | undefined {
    return this.refs.get(branch);
  }
  treeAt(commit: string | undefined): Tree {
    return commit === undefined ? new Map() : (this.trees.get(this.commits.get(commit)!.tree) ?? new Map());
  }
  files(branch = this.defaultBranch ?? ""): Record<string, string> {
    return Object.fromEntries([...this.treeAt(this.refs.get(branch))].map(([path, blob]) => [path, this.blobs.get(blob)!]));
  }
  file(path: string, branch?: string): string | undefined {
    return this.files(branch)[path];
  }
  commitCount(branch = this.defaultBranch ?? ""): number {
    let count = 0;
    for (let sha = this.refs.get(branch); sha !== undefined; sha = this.commits.get(sha)!.parents[0]) count += 1;
    return count;
  }

  storeBlob(text: string): string {
    const sha = blobSha(text);
    this.blobs.set(sha, text);
    return sha;
  }
  storeTree(tree: Tree): string {
    const sha = sha1(`tree ${JSON.stringify([...tree].sort())}`);
    this.trees.set(sha, tree);
    return sha;
  }
  storeCommit(tree: string, parents: string[], message: string, author: string): string {
    this.counter += 1;
    const sha = sha1(`commit ${this.name} ${this.counter} ${tree} ${parents.join(" ")} ${message}`);
    this.commits.set(sha, { sha, parents, tree, message, author, date: this.stamp() });
    return sha;
  }
  /** One commit on `branch` (made if it does not exist) with `changes` on top of its head. */
  commit(branch: string, changes: Changes, message: string, author: string): string {
    const parent = this.refs.get(branch);
    const tree = new Map(this.treeAt(parent));
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) tree.delete(path);
      else tree.set(path, this.storeBlob(text));
    }
    const sha = this.storeCommit(this.storeTree(tree), parent === undefined ? [] : [parent], message, author);
    this.refs.set(branch, sha);
    if (this.defaultBranch === undefined) this.defaultBranch = branch;
    return sha;
  }
  write(path: string, text: string, branch = this.defaultBranch ?? "main"): void {
    this.commit(branch, { [path]: text }, `Write ${path}`, this.owner);
  }
  updateBranch(branch: string): void {
    const [head, main] = [this.refs.get(branch)!, this.refs.get(this.defaultBranch!)!];
    const [before, now] = [this.treeAt(this.madeFrom.get(branch)), this.treeAt(head)];
    const tree = new Map(this.treeAt(main));
    for (const [path, blob] of now) if (before.get(path) !== blob) tree.set(path, blob);
    for (const path of before.keys()) if (!now.has(path)) tree.delete(path);
    this.refs.set(branch, this.storeCommit(this.storeTree(tree), [head, main], `Merge ${this.defaultBranch} into ${branch}`, this.owner));
    this.madeFrom.set(branch, main);
  }
  /** The id of the tree of the files under `prefix` at `commit`, or undefined when there are none. */
  subtreeId(commit: string | undefined, prefix: string): string | undefined {
    const entries: Tree = new Map();
    for (const [path, blob] of this.treeAt(commit)) if (path.startsWith(`${prefix}/`)) entries.set(path.slice(prefix.length + 1), blob);
    return entries.size === 0 ? undefined : this.storeTree(entries);
  }
  /** A commit and everything it was made on. */
  lineage(sha: string | undefined): Set<string> {
    const seen = new Set<string>();
    const next = sha === undefined ? [] : [sha];
    for (let at = next.pop(); at !== undefined; at = next.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      next.push(...(this.commits.get(at)?.parents ?? []));
    }
    return seen;
  }
  /** The commits `head` has and `base` does not, oldest first: what GitHub lists for a pull request. */
  commitsBetween(base: string | undefined, head: string | undefined): Commit[] {
    const have = this.lineage(base);
    return [...this.lineage(head)].filter((sha) => !have.has(sha)).map((sha) => this.commits.get(sha)!).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  isEmpty(): boolean {
    return this.defaultBranch === undefined;
  }
}

const LOGIN_CASE = (text: string): string => text.toLowerCase();

export function createGitHubWorld(): GitHubWorld {
  const users = new Map<string, string>();
  const orgs = new Map<string, { name: string; canCreate: boolean }>();
  const repos = new Map<string, RepoState>();
  const requests: GitHubWorld["requests"] = [];
  const unexpected: string[] = [];
  let nextPull = 0;
  let nextReview = 0;
  let clock = Date.UTC(2026, 0, 1);
  const stamp = (): string => new Date((clock += 60_000)).toISOString().replace(".000Z", "Z");

  const world: GitHubWorld = {
    login: "casey",
    settleNewRepos: 0,
    requests,
    unexpected,
    addUser: (login) => void users.set(LOGIN_CASE(login), login),
    addOrg: (name, o) => void orgs.set(LOGIN_CASE(name), { name, canCreate: o?.canCreate ?? true }),
    addRepo(name, o) {
      const owner = name.split("/")[0]!;
      const repo = new RepoState(name, owner, o?.private ?? true, stamp);
      repo.approvals = o?.approvals ?? 0;
      repo.protectedMain = o?.protectedMain ?? false;
      repo.access = Object.fromEntries(Object.entries(o?.access ?? {}).map(([login, level]) => [LOGIN_CASE(login), level]));
      repos.set(LOGIN_CASE(name), repo);
      if (o?.files !== undefined) repo.commit("main", o.files, "Initial commit", owner);
      return repo;
    },
    repo(name) {
      const found = repos.get(LOGIN_CASE(name));
      if (!found) throw new Error(`no repo ${name} in the world`);
      return found;
    },
    handle: (method, path, body) => handle(method, path, body),
    fetch: async (url, init) => {
      const target = new URL(url);
      const text = init.body;
      const answer = handle(init.method ?? "GET", target.pathname + target.search, text === undefined ? undefined : (JSON.parse(text) as unknown));
      const empty = answer.status === 204 || answer.body === undefined;
      return new Response(empty ? null : JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
    },
  };

  const known = (login: string): string | undefined => users.get(LOGIN_CASE(login)) ?? orgs.get(LOGIN_CASE(login))?.name ?? (LOGIN_CASE(login) === LOGIN_CASE(world.login) ? world.login : undefined);

  /** What `login` can do in the repo: `admin` is the owner, `none` cannot even see a private repo. */
  const levelOf = (repo: RepoState, login: string): "admin" | "write" | "read" | "none" => {
    if (LOGIN_CASE(login) === LOGIN_CASE(repo.ownerLogin) && !orgs.has(LOGIN_CASE(repo.ownerLogin))) return "admin";
    return repo.access[LOGIN_CASE(login)] ?? (repo.isPrivate ? "none" : "read");
  };
  const canWrite = (repo: RepoState, login: string): boolean => ["admin", "write"].includes(levelOf(repo, login));

  function handle(method: string, rawPath: string, body: unknown): Answer {
    const [pathname = "", query = ""] = rawPath.split("?");
    const path = decodeURIComponent(pathname);
    const params = new URLSearchParams(query);
    const operation = path === "/graphql" && typeof body === "object" && body !== null ? String((body as Record<string, unknown>).operationName) : undefined;
    requests.push({ method, path: rawPath, ...(operation !== undefined ? { operation } : {}), ...(body !== undefined ? { body } : {}) });

    const answer = route(method, path, params, (body ?? {}) as Record<string, unknown>);
    if (answer) return answer;
    unexpected.push(`${method} ${path}${operation ? ` ${operation}` : ""}`);
    return refuse(500, `the world does not know ${method} ${path}`);
  }

  function route(method: string, path: string, params: URLSearchParams, body: Record<string, unknown>): Answer | undefined {
    const login = world.login;
    if (method === "GET" && path === "/user") return ok({ login });
    if (method === "GET" && path === "/user/orgs") return ok([...orgs.values()].map((org) => ({ login: org.name })));
    const user = /^\/users\/([^/]+)$/.exec(path);
    if (method === "GET" && user) {
      const found = known(user[1]!);
      return found ? ok({ login: found }) : notFound();
    }
    if (method === "POST" && path === "/user/repos") return createRepo(login, login, body);
    const org = /^\/orgs\/([^/]+)\/repos$/.exec(path);
    if (method === "POST" && org) {
      const found = orgs.get(LOGIN_CASE(org[1]!));
      if (!found) return notFound();
      return found.canCreate ? createRepo(found.name, login, body) : refuse(403, "You do not have permission to create repositories in this organization.");
    }
    if (method === "POST" && path === "/graphql") return graphql(body);

    const scoped = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!scoped) return undefined;
    const repo = repos.get(LOGIN_CASE(`${scoped[1]}/${scoped[2]}`));
    if (!repo || levelOf(repo, login) === "none") return notFound();
    return repoRoute(repo, method, scoped[3] ?? "", params, body);
  }

  function createRepo(owner: string, creator: string, body: Record<string, unknown>): Answer {
    const name = String(body.name);
    const full = `${owner}/${name}`;
    if (repos.has(LOGIN_CASE(full))) return { status: 422, body: { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] } };
    const repo = world.addRepo(full, { private: body.private !== false, access: { [creator]: "write" }, ...(body.auto_init === true ? { files: { "README.md": `# ${name}\n` } } : {}) });
    repo.settling = world.settleNewRepos;
    return ok({ full_name: full, private: repo.isPrivate, default_branch: repo.defaultBranch ?? "main" }, 201);
  }

  function visibleFacts(repo: RepoState, level: string): unknown {
    return { full_name: repo.name, private: repo.isPrivate, default_branch: repo.defaultBranch ?? "main", permissions: { push: level === "admin" || level === "write" }, allow_merge_commit: repo.allow.merge, allow_squash_merge: repo.allow.squash, allow_rebase_merge: repo.allow.rebase };
  }

  const OPERATIONS = new Set(["Team", "Instructions", "Board", "Item", "Closed", "Texts"]);
  const PAGE = 100;
  const blobFacts = (repo: RepoState, path: string, blob: string): unknown =>
    repo.truncated.has(path) ? { oid: blob, text: null, isTruncated: true } : { oid: blob, text: repo.blobs.get(blob)!, isTruncated: false };

  /** What `object(expression: "<ref>:<path>")` answers: a blob, a tree, or null. The ref is HEAD, a branch or a commit. */
  function objectAt(repo: RepoState, expression: string): unknown {
    const colon = expression.indexOf(":");
    const at = expression.slice(0, colon);
    const path = expression.slice(colon + 1);
    const commit = at === "HEAD" ? (repo.defaultBranch === undefined ? undefined : repo.head(repo.defaultBranch)) : (repo.head(at) ?? (repo.commits.has(at) ? at : undefined));
    if (commit === undefined) return null;
    const blob = repo.treeAt(commit).get(path);
    if (blob !== undefined) return blobFacts(repo, path, blob);
    const tree = repo.subtreeId(commit, path);
    return tree === undefined ? null : { oid: tree };
  }

  /** The latest review of everyone whose review counts that is not a plain comment: whether one asks for changes, and how many approve. */
  function verdictOf(repo: RepoState, pull: WorldPull): { changes: boolean; approvals: number } {
    const latest = new Map<string, WorldPull["reviews"][number]>();
    for (const review of pull.reviews) if (review.state !== "COMMENTED") latest.set(LOGIN_CASE(review.user), review);
    const states = [...latest.values()].filter((review) => LOGIN_CASE(review.user) !== LOGIN_CASE(pull.author) && canWrite(repo, review.user)).map((review) => review.state);
    return { changes: states.includes("CHANGES_REQUESTED"), approvals: states.filter((state) => state === "APPROVED").length };
  }

  /** GitHub says what the reviews come to in a repo that needs none too. Only one nobody has decided on has no decision there. */
  function reviewDecision(repo: RepoState, pull: WorldPull): string | null {
    const { changes, approvals } = verdictOf(repo, pull);
    if (changes) return "CHANGES_REQUESTED";
    if (approvals >= Math.max(1, repo.approvals)) return "APPROVED";
    return repo.approvals === 0 ? null : "REVIEW_REQUIRED";
  }

  /** The newest entries of a list, as many as `query` asks for with `<field>(last: n`; undefined when it does not ask for them. */
  function newest<T>(query: string, field: string, list: readonly T[], show: (entry: T) => unknown): { nodes: unknown[] } | undefined {
    const last = new RegExp(`\\b${field}\\(last: (\\d+)`).exec(query)?.[1];
    return last === undefined ? undefined : { nodes: list.slice(-Number(last)).map(show) };
  }

  /** The comments themselves, the commits and the review requests are answered only to a query that asks for them, as GitHub does. */
  function pullNode(repo: RepoState, pull: WorldPull, query: string): unknown {
    const changes = Object.entries(changesOf(repo, pull));
    const before = repo.treeAt(repo.madeFrom.get(pull.head) ?? repo.head(pull.base));
    const deleted = (login: string): boolean => pull.ghost === true && LOGIN_CASE(login) === LOGIN_CASE(pull.author);
    const person = (login: string | undefined): unknown => (login === undefined || deleted(login) ? null : { login });
    const head = repo.head(pull.head) ?? pull.lastHead;
    const listed = repo.filesNotReady > 0 ? [] : changes.slice(0, 20).map(([path, text]) => ({ path, changeType: text === null ? "DELETED" : before.has(path) ? "MODIFIED" : "ADDED" }));
    return {
      number: pull.number,
      title: pull.title,
      state: pull.merged ? "MERGED" : pull.state === "open" ? "OPEN" : "CLOSED",
      createdAt: pull.createdAt,
      updatedAt: pull.updatedAt,
      closedAt: pull.closedAt ?? null,
      mergedAt: pull.mergedAt ?? null,
      isCrossRepository: pull.fork === true,
      headRefName: pull.head,
      headRefOid: head ?? "",
      baseRefName: pull.base,
      changedFiles: changes.length,
      reviewDecision: reviewDecision(repo, pull),
      author: person(pull.author),
      mergedBy: person(pull.mergedBy),
      files: { nodes: listed },
      reviewRequests: { nodes: pull.requested.map((login) => ({ requestedReviewer: { login } })) },
      reviews: {
        nodes: pull.reviews.map((review) => ({ author: person(review.user), state: review.state, submittedAt: review.at, body: review.body, commit: { oid: review.commit } })),
      },
      comments: {
        totalCount: pull.comments.length,
        ...newest(query, "comments", pull.comments, (comment) => ({ author: person(comment.user), createdAt: comment.at, body: comment.body })),
      },
      commits: newest(query, "commits", repo.commitsBetween(repo.head(pull.base), head), (commit) => ({
        commit: { committedDate: commit.date, parents: { totalCount: commit.parents.length }, author: { user: person(commit.author) } },
      })),
      asks: newest(query, "asks: timelineItems", pull.asks, (ask) => ({ createdAt: ask.at, actor: person(ask.by), requestedReviewer: person(ask.who) })),
      closing: { nodes: pull.state === "closed" && !pull.merged ? [{ createdAt: pull.closedAt, actor: person(pull.closedBy) }] : [] },
    };
  }

  /**
   * What `refs(refPrefix: "refs/heads/<prefix>", query: "<part>")` answers, the last names first. A ref is named without
   * the prefix, and GitHub counts its pull requests by that name: with any prefix past `refs/heads/` it finds none.
   * `part` matches anywhere in a name.
   */
  function refsFacts(repo: RepoState, prefix: string, part: string): unknown {
    const names = repo.branches().filter((branch) => branch.startsWith(prefix)).map((branch) => branch.slice(prefix.length)).filter((name) => name.includes(part)).sort().reverse();
    return {
      totalCount: names.length,
      nodes: names.slice(0, PAGE).map((name) => {
        const oid = repo.head(`${prefix}${name}`)!;
        const counted = repo.pulls.filter((pull) => pull.head === name && pull.fork !== true);
        return { name, target: { oid, committedDate: repo.commits.get(oid)!.date }, associatedPullRequests: { totalCount: counted.length } };
      }),
    };
  }

  function graphql(body: Record<string, unknown>): Answer | undefined {
    const operation = String(body.operationName);
    if (!OPERATIONS.has(operation)) return undefined;
    const variables = (body.variables ?? {}) as Record<string, unknown>;
    const query = String(body.query);
    const repo = repos.get(LOGIN_CASE(`${String(variables.owner)}/${String(variables.name)}`));
    const level = repo ? levelOf(repo, world.login) : "none";
    if (!repo || level === "none") return ok({ data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] });
    const branch = repo.defaultBranch;
    const fields: Record<string, unknown> = {
      nameWithOwner: repo.name,
      isPrivate: repo.isPrivate,
      isEmpty: repo.isEmpty(),
      viewerPermission: level === "admin" ? "ADMIN" : level === "write" ? "WRITE" : "READ",
      defaultBranchRef: branch === undefined ? null : { name: branch, target: { oid: repo.head(branch) } },
    };
    for (const alias of query.matchAll(/(\w+):\s*object\(expression:\s*"([^"]+)"\)/g)) fields[alias[1]!] = objectAt(repo, alias[2]!);

    const pulls = (pick: (pull: WorldPull) => boolean): WorldPull[] => repo.pulls.filter(pick);
    if (operation === "Board" && query.includes("pullRequests(")) {
      const open = pulls((pull) => pull.state === "open");
      fields.pullRequests = { totalCount: open.length, nodes: open.slice(0, PAGE).map((pull) => pullNode(repo, pull, query)) };
    }
    const refs = /refs\(refPrefix: "refs\/heads\/([^"]*)"(?:, query: "([^"]*)")?/.exec(query);
    if (operation === "Board" && refs !== null) fields.refs = refsFacts(repo, refs[1]!, refs[2] ?? "");
    if (operation === "Closed") {
      const closed = pulls((pull) => pull.state === "closed" && !pull.merged).sort((a, b) => b.number - a.number);
      const from = typeof variables.cursor === "string" ? Number(variables.cursor) : 0;
      const page = closed.slice(from, from + PAGE);
      fields.pullRequests = { pageInfo: { hasNextPage: from + PAGE < closed.length, endCursor: String(from + PAGE) }, nodes: page.map((pull) => pullNode(repo, pull, query)) };
    }
    if (operation === "Item") {
      const ref = String(variables.ref).replace(/^refs\/heads\//, "");
      const head = repo.head(ref);
      fields.squashMergeAllowed = repo.allow.squash;
      fields.mergeCommitAllowed = repo.allow.merge;
      fields.rebaseMergeAllowed = repo.allow.rebase;
      fields.ref = head === undefined ? null : { target: { oid: head, committedDate: repo.commits.get(head)!.date } };
      fields.onBranch = objectAt(repo, String(variables.branchText));
      fields.onMain = objectAt(repo, String(variables.mainText));
      const named = pulls((pull) => pull.head === variables.branch).sort((a, b) => b.number - a.number);
      fields.pullRequests = { nodes: named.slice(0, 10).map((pull) => pullNode(repo, pull, query)) };
      if (repo.filesNotReady > 0) repo.filesNotReady -= 1;
    }
    return ok({ data: { viewer: { login: world.login }, repository: fields } });
  }

  function repoRoute(repo: RepoState, method: string, rest: string, params: URLSearchParams, body: Record<string, unknown>): Answer | undefined {
    const login = world.login;
    const level = levelOf(repo, login);
    const author = login;
    if (method === "GET" && rest === "") return ok(visibleFacts(repo, level));

    const permission = /^\/collaborators\/([^/]+)\/permission$/.exec(rest);
    if (method === "GET" && permission) {
      const who = known(permission[1]!);
      return who ? ok({ permission: levelOf(repo, who) }) : notFound();
    }

    const contents = /^\/contents\/(.+)$/.exec(rest);
    if (contents) return contentsRoute(repo, method, contents[1]!, params, body);

    if (rest.startsWith("/git/")) {
      if (repo.isEmpty()) return refuse(409, "Git Repository is empty.");
      if (repo.settling > 0) {
        repo.settling -= 1;
        return refuse(409, "Git Repository is empty.");
      }
      return gitRoute(repo, method, rest.slice("/git".length), body, author);
    }

    return pullsRoute(repo, method, rest, params, body, author);
  }

  function contentsRoute(repo: RepoState, method: string, path: string, params: URLSearchParams, body: Record<string, unknown>): Answer | undefined {
    if (method === "GET") {
      const ref = params.get("ref") ?? repo.defaultBranch;
      const commit = ref === null || ref === undefined ? undefined : (repo.head(ref) ?? (repo.commits.has(ref) ? ref : undefined));
      const text = commit === undefined ? undefined : [...repo.treeAt(commit)].find(([name]) => name === path);
      if (!text) return notFound();
      const content = repo.blobs.get(text[1])!;
      return ok({ type: "file", path, sha: text[1], encoding: "base64", content: Buffer.from(content, "utf8").toString("base64") });
    }
    if (method === "DELETE") return removeRoute(repo, path, body);
    if (method !== "PUT") return undefined;
    if (!canWrite(repo, world.login)) return notFound();
    const text = Buffer.from(String(body.content), "base64").toString("utf8");
    const message = String(body.message);
    if (repo.isEmpty()) {
      if (body.branch !== undefined) return refuse(404, "Branch not found");
      const commit = repo.commit("main", { [path]: text }, message, world.login);
      return ok({ content: { sha: blobSha(text) }, commit: { sha: commit } }, 201);
    }
    const branch = typeof body.branch === "string" ? body.branch : repo.defaultBranch!;
    const head = repo.head(branch);
    if (head === undefined) return refuse(404, `Branch ${branch} not found`);
    if (repo.protectedMain && branch === repo.defaultBranch) return refuse(409, "Changes must be made through a pull request.");
    const existing = repo.treeAt(head).get(path);
    if (existing !== undefined) {
      if (body.sha === undefined) return refuse(422, "Invalid request. \"sha\" wasn't supplied.");
      if (body.sha !== existing) return refuse(409, `${path} does not match ${String(body.sha)}`);
    }
    const commit = repo.commit(branch, { [path]: text }, message, world.login);
    return ok({ content: { sha: blobSha(text) }, commit: { sha: commit } }, existing === undefined ? 201 : 200);
  }

  function removeRoute(repo: RepoState, path: string, body: Record<string, unknown>): Answer {
    const branch = typeof body.branch === "string" ? body.branch : (repo.defaultBranch ?? "");
    const existing = repo.treeAt(repo.head(branch)).get(path);
    if (!canWrite(repo, world.login) || existing === undefined) return notFound();
    if (repo.protectedMain && branch === repo.defaultBranch) return refuse(409, "Changes must be made through a pull request.");
    if (body.sha === undefined) return refuse(422, "Invalid request. \"sha\" wasn't supplied.");
    if (body.sha !== existing) return refuse(409, `${path} does not match ${String(body.sha)}`);
    return ok({ content: null, commit: { sha: repo.commit(branch, { [path]: null }, String(body.message), world.login) } });
  }

  function gitRoute(repo: RepoState, method: string, rest: string, body: Record<string, unknown>, author: string): Answer | undefined {
    if (!canWrite(repo, author) && method !== "GET") return notFound();
    const ref = /^\/ref\/heads\/(.+)$/.exec(rest);
    if (method === "GET" && ref) {
      const head = repo.head(ref[1]!);
      return head === undefined ? notFound() : ok({ ref: `refs/heads/${ref[1]}`, object: { sha: head } });
    }
    if (method === "POST" && rest === "/refs") {
      const name = String(body.ref).replace(/^refs\/heads\//, "");
      if (repo.head(name) !== undefined) return refuse(422, "Reference already exists");
      if (!repo.commits.has(String(body.sha))) return refuse(422, "Object does not exist");
      repo.refs.set(name, String(body.sha));
      repo.madeFrom.set(name, String(body.sha));
      return ok({ ref: `refs/heads/${name}`, object: { sha: String(body.sha) } }, 201);
    }
    const treeOf = /^\/trees\/([0-9a-f]{40})$/.exec(rest);
    if (method === "GET" && treeOf) {
      const tree = repo.trees.get(treeOf[1]!);
      if (!tree) return notFound();
      return ok({ sha: treeOf[1], truncated: repo.truncatedTrees, tree: [...tree].map(([path, blob]) => ({ path, mode: "100644", type: "blob", sha: blob })) });
    }
    const commitOf = /^\/commits\/([0-9a-f]{40})$/.exec(rest);
    if (method === "GET" && commitOf) {
      const commit = repo.commits.get(commitOf[1]!);
      return commit ? ok({ sha: commit.sha, tree: { sha: commit.tree } }) : notFound();
    }
    if (method === "POST" && rest === "/trees") {
      const tree = new Map(repo.trees.get(String(body.base_tree)) ?? []);
      for (const entry of body.tree as Array<{ path: string; content: string }>) tree.set(entry.path, repo.storeBlob(entry.content));
      return ok({ sha: repo.storeTree(tree) }, 201);
    }
    if (method === "POST" && rest === "/commits") {
      return ok({ sha: repo.storeCommit(String(body.tree), body.parents as string[], String(body.message), author) }, 201);
    }
    const heads = /^\/refs\/heads\/(.+)$/.exec(rest);
    if (heads && method === "PATCH") {
      const name = heads[1]!;
      const current = repo.head(name);
      if (current === undefined) return refuse(422, "Reference does not exist");
      if (repo.protectedMain && name === repo.defaultBranch) return refuse(422, `Protected branch update failed for refs/heads/${name}.`);
      if (body.force !== true && !repo.lineage(String(body.sha)).has(current)) return refuse(422, "Update is not a fast forward");
      repo.refs.set(name, String(body.sha));
      return ok({ ref: `refs/heads/${name}`, object: { sha: String(body.sha) } });
    }
    if (heads && method === "DELETE") {
      const name = heads[1]!;
      if (repo.head(name) === undefined) return refuse(422, "Reference does not exist");
      if (name === repo.defaultBranch) return refuse(422, "Cannot delete the default branch");
      for (const pull of repo.pulls) if (pull.head === name) pull.lastHead = repo.head(name);
      repo.refs.delete(name);
      return { status: 204, body: undefined };
    }
    return undefined;
  }

  /** The paths a branch changed since it was made, and what it holds there. Of a branch that is gone, nothing is known. */
  function changesOf(repo: RepoState, pull: WorldPull): Changes {
    const start = repo.madeFrom.get(pull.head) ?? repo.head(pull.base);
    const [before, now] = [repo.treeAt(start), repo.treeAt(repo.head(pull.head))];
    const changes: Changes = {};
    for (const [path, blob] of now) if (before.get(path) !== blob) changes[path] = repo.blobs.get(blob)!;
    if (repo.head(pull.head) !== undefined) for (const path of before.keys()) if (!now.has(path)) changes[path] = null;
    return changes;
  }

  /** Marks the pull request as changed now and returns the time. */
  function touch(pull: WorldPull): string {
    pull.updatedAt = stamp();
    return pull.updatedAt;
  }

  function pullFacts(repo: RepoState, pull: WorldPull): unknown {
    const id = [...repos.values()].indexOf(repo) + 1;
    return {
      number: pull.number,
      state: pull.state,
      merged: pull.merged,
      head: { sha: repo.head(pull.head), ref: pull.head, repo: { id } },
      base: { ref: pull.base, repo: { id } },
    };
  }

  function pullsRoute(repo: RepoState, method: string, rest: string, params: URLSearchParams, body: Record<string, unknown>, author: string): Answer | undefined {
    if (method === "POST" && rest === "/pulls") {
      const head = String(body.head);
      const base = String(body.base);
      const headSha = repo.head(head);
      if (headSha === undefined || repo.head(base) === undefined) return refuse(422, "Validation Failed: head or base is not a branch");
      if (headSha === repo.head(base)) return refuse(422, "Validation Failed: No commits between base and head");
      const now = stamp();
      const pull: WorldPull = { number: (nextPull += 1), title: String(body.title), body: String(body.body ?? ""), author, head, base, state: "open", merged: false, requested: [], asks: [], reviews: [], comments: [], createdAt: now, updatedAt: now, lastHead: headSha };
      repo.pulls.push(pull);
      return ok({ number: pull.number }, 201);
    }
    const pullPath = /^\/pulls\/(\d+)(\/.*)?$/.exec(rest);
    const comment = /^\/issues\/(\d+)\/comments$/.exec(rest);
    const number = Number((pullPath ?? comment)?.[1]);
    const pull = repo.pulls.find((candidate) => candidate.number === number);
    if (!pullPath && !comment) return undefined;
    if (!pull) return notFound();
    const sub = pullPath?.[2] ?? "";

    if (comment && method === "POST") {
      pull.comments.push({ user: author, body: String(body.body), at: touch(pull) });
      return ok({ id: pull.comments.length }, 201);
    }
    if (method === "GET" && sub === "") return ok(pullFacts(repo, pull));
    if (method === "PATCH" && sub === "") {
      if (body.title !== undefined) pull.title = String(body.title);
      if (body.body !== undefined) pull.body = String(body.body);
      if (body.state === "closed" && pull.state === "open") {
        pull.state = "closed";
        pull.closedAt = touch(pull);
        pull.closedBy = author;
        pull.lastHead = repo.head(pull.head) ?? pull.lastHead;
      } else touch(pull);
      return ok(pullFacts(repo, pull));
    }
    if (method === "GET" && sub === "/files") {
      const page = Number(params.get("page") ?? 1);
      const size = Number(params.get("per_page") ?? 30);
      const names = Object.entries(changesOf(repo, pull)).map(([filename, text]) => ({ filename, status: text === null ? "removed" : "added" }));
      return ok(names.slice((page - 1) * size, page * size));
    }
    if (method === "POST" && sub === "/requested_reviewers") {
      const names = body.reviewers as string[];
      for (const name of names) {
        if (LOGIN_CASE(name) === LOGIN_CASE(pull.author)) return refuse(422, "Review cannot be requested from pull request author.");
        if (!canWrite(repo, name)) return refuse(422, "Reviews may only be requested from collaborators. One or more of the users or teams you specified is not a collaborator of the repository.");
      }
      const at = touch(pull);
      for (const name of names) {
        if (pull.requested.some((have) => LOGIN_CASE(have) === LOGIN_CASE(name))) continue;
        pull.requested.push(name);
        pull.asks.push({ by: author, who: name, at });
      }
      return ok({ number: pull.number }, 201);
    }
    if (method === "POST" && sub === "/reviews") {
      const event = String(body.event);
      if (LOGIN_CASE(author) === LOGIN_CASE(pull.author) && (event === "APPROVE" || event === "REQUEST_CHANGES")) {
        return refuse(422, event === "APPROVE" ? "Unprocessable Entity: Can not approve your own pull request" : "Unprocessable Entity: Can not request changes on your own pull request");
      }
      if (body.commit_id !== undefined && body.commit_id !== repo.head(pull.head)) return refuse(422, "Unprocessable Entity: Head branch was modified. Review and try the merge again.");
      const state = event === "APPROVE" ? "APPROVED" : event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED";
      pull.reviews.push({ id: (nextReview += 1), user: author, state, commit: String(body.commit_id ?? repo.head(pull.head)), body: String(body.body ?? ""), at: touch(pull) });
      pull.requested = pull.requested.filter((name) => LOGIN_CASE(name) !== LOGIN_CASE(author));
      return ok({ id: nextReview });
    }
    if (method === "PUT" && sub === "/merge") return mergeRoute(repo, pull, body, author);
    return undefined;
  }

  function mergeRoute(repo: RepoState, pull: WorldPull, body: Record<string, unknown>, author: string): Answer {
    if (pull.state !== "open") return refuse(405, "Pull Request is not mergeable");
    if (body.sha !== undefined && body.sha !== repo.head(pull.head)) return refuse(409, "Head branch was modified. Review and try the merge again.");
    if (repo.mergeNotReady > 0) {
      repo.mergeNotReady -= 1;
      return refuse(405, "Base branch was modified. Review and try the merge again.");
    }
    // Reviews hold a merge back only where the repo needs them.
    if (pull.base === repo.defaultBranch && repo.approvals > 0) {
      const { changes, approvals } = verdictOf(repo, pull);
      if (changes) return refuse(405, "Changes were requested on this pull request.");
      if (approvals < repo.approvals) return refuse(405, `At least ${repo.approvals} approving review is required by reviewers with write access.`);
    }
    if (!canWrite(repo, author)) return notFound();
    const merged = repo.commit(pull.base, changesOf(repo, pull), typeof body.commit_title === "string" ? body.commit_title : `Merge pull request #${pull.number}`, author);
    pull.state = "closed";
    pull.merged = true;
    pull.mergedAt = pull.closedAt = touch(pull);
    pull.mergedBy = author;
    pull.lastHead = repo.head(pull.head) ?? pull.lastHead;
    return ok({ merged: true, sha: merged });
  }

  return world;
}

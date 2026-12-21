import { COMMIT, GitHubError, authed, badResponse, encodeSegments, getJson, isRecord, messageOf, parseJson, repoApi, type GitHubSource } from "./client.js";

export interface FileAt {
  text: string;
  /** The blob's sha. */
  sha: string;
}

export type PutResult = { ok: true; blob: string; commit: string } | { ok: false; why: "changed" | "refused"; message: string };
export type CommitResult = { ok: true; commit: string } | { ok: false; why: "changed" | "refused"; message: string };

const isSha = (value: unknown): value is string => typeof value === "string" && COMMIT.test(value);

async function readAt(src: GitHubSource, path: string, ref: string | undefined): Promise<FileAt | undefined> {
  const query = ref === undefined ? "" : `?ref=${encodeURIComponent(ref)}`;
  let body: unknown;
  try {
    body = await getJson(src, `${repoApi(src)}/contents/${encodeSegments(path)}${query}`, "the file");
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "not-found") return undefined;
    throw error;
  }
  if (!isRecord(body) || body.type !== "file" || !isSha(body.sha)) throw badResponse("the file");
  if (body.encoding === "none") throw new GitHubError("too-large", "the file is larger than GitHub will send in one piece");
  if (body.encoding !== "base64" || typeof body.content !== "string") throw badResponse("the file");
  return { text: Buffer.from(body.content, "base64").toString("utf8"), sha: body.sha };
}

/** The file at `path` on `ref` (a branch, tag or commit), or undefined when there is none. A file over 1 MB throws `too-large`. */
export function readFile(src: GitHubSource, path: string, ref: string): Promise<FileAt | undefined> {
  return readAt(src, path, ref);
}

/**
 * Why GitHub didn't take a change to one file. The file is read again: a blob other than `sha` means someone changed it
 * first (`changed`), the same blob means GitHub refused for its own reasons (`refused`).
 */
async function whyNot(src: GitHubSource, f: { path: string; branch?: string; sha?: string }, answer: string): Promise<{ ok: false; why: "changed" | "refused"; message: string }> {
  const now = await readAt(src, f.path, f.branch);
  return { ok: false, why: now?.sha !== f.sha ? "changed" : "refused", message: messageOf(answer) };
}

/**
 * Creates or replaces one file as a commit. `sha` is the blob being replaced (absent for a new file); `branch` absent
 * means the default branch, which also seeds an empty repo.
 */
export async function putFile(src: GitHubSource, f: { path: string; text: string; message: string; branch?: string; sha?: string }): Promise<PutResult> {
  const reply = await authed(src, {
    method: "PUT",
    path: `${repoApi(src)}/contents/${encodeSegments(f.path)}`,
    body: {
      message: f.message,
      content: Buffer.from(f.text, "utf8").toString("base64"),
      ...(f.branch !== undefined ? { branch: f.branch } : {}),
      ...(f.sha !== undefined ? { sha: f.sha } : {}),
    },
    passStatuses: [409, 422],
  });
  if (reply.status < 300) {
    const body = parseJson(reply.text, "the saved file");
    const blob = isRecord(body) && isRecord(body.content) ? body.content.sha : undefined;
    const commit = isRecord(body) && isRecord(body.commit) ? body.commit.sha : undefined;
    if (!isSha(blob) || !isSha(commit)) throw badResponse("the saved file");
    return { ok: true, blob, commit };
  }
  return whyNot(src, f, reply.text);
}

/** Removes one file from `branch` as a commit. `sha` is the blob that goes; a file that is already gone is `changed`. */
export async function deleteFile(src: GitHubSource, f: { path: string; message: string; branch: string; sha: string }): Promise<CommitResult> {
  const reply = await authed(src, {
    method: "DELETE",
    path: `${repoApi(src)}/contents/${encodeSegments(f.path)}`,
    body: { message: f.message, sha: f.sha, branch: f.branch },
    passStatuses: [404, 409, 422],
  });
  if (reply.status >= 300) return whyNot(src, f, reply.text);
  const body = parseJson(reply.text, "the removed file");
  const commit = isRecord(body) && isRecord(body.commit) ? body.commit.sha : undefined;
  if (!isSha(commit)) throw badResponse("the removed file");
  return { ok: true, commit };
}

async function headOf(src: GitHubSource, branch: string): Promise<{ sha: string } | { status: number; message: string }> {
  const reply = await authed(src, { method: "GET", path: `${repoApi(src)}/git/ref/heads/${encodeSegments(branch)}`, passStatuses: [409] });
  if (reply.status === 409) return { status: 409, message: messageOf(reply.text) };
  const body = parseJson(reply.text, "the branch");
  const sha = isRecord(body) && isRecord(body.object) ? body.object.sha : undefined;
  if (!isSha(sha)) throw badResponse("the branch");
  return { sha };
}

/** Makes branch `name` from the head of branch `from`. `exists` when there already is one called `name`. */
export async function createBranch(src: GitHubSource, name: string, from: string): Promise<"created" | "exists"> {
  const head = await headOf(src, from);
  if (!("sha" in head)) throw new GitHubError("bad-response", `GitHub answered HTTP ${head.status}`);
  const reply = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/git/refs`,
    body: { ref: `refs/heads/${name}`, sha: head.sha },
    passStatuses: [422],
  });
  if (reply.status < 300) return "created";
  if (/reference already exists/i.test(messageOf(reply.text))) return "exists";
  throw new GitHubError("bad-response", "GitHub answered HTTP 422");
}

/**
 * Commits all of `files` to `branch` as one commit on top of its head. If the branch moved meanwhile or GitHub
 * refuses, the branch's head is read again: a different head is `changed`, the same one `refused`.
 */
export async function commitFiles(src: GitHubSource, c: { branch: string; files: Array<{ path: string; text: string }>; message: string }): Promise<CommitResult> {
  const refused = (message: string): CommitResult => ({ ok: false, why: "refused", message });
  const head = await headOf(src, c.branch);
  if (!("sha" in head)) return refused(head.message);

  const parent = parseJson((await authed(src, { method: "GET", path: `${repoApi(src)}/git/commits/${head.sha}` })).text, "the commit");
  const baseTree = isRecord(parent) && isRecord(parent.tree) ? parent.tree.sha : undefined;
  if (!isSha(baseTree)) throw badResponse("the commit");

  const tree = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/git/trees`,
    body: { base_tree: baseTree, tree: c.files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.text })) },
    passStatuses: [409, 422],
  });
  if (tree.status >= 300) return refused(messageOf(tree.text));
  const treeBody = parseJson(tree.text, "the new tree");
  if (!isRecord(treeBody) || !isSha(treeBody.sha)) throw badResponse("the new tree");

  const made = await authed(src, {
    method: "POST",
    path: `${repoApi(src)}/git/commits`,
    body: { message: c.message, tree: treeBody.sha, parents: [head.sha] },
    passStatuses: [409, 422],
  });
  if (made.status >= 300) return refused(messageOf(made.text));
  const madeBody = parseJson(made.text, "the new commit");
  if (!isRecord(madeBody) || !isSha(madeBody.sha)) throw badResponse("the new commit");

  const moved = await authed(src, {
    method: "PATCH",
    path: `${repoApi(src)}/git/refs/heads/${encodeSegments(c.branch)}`,
    body: { sha: madeBody.sha, force: false },
    passStatuses: [403, 409, 422],
  });
  if (moved.status < 300) return { ok: true, commit: madeBody.sha };
  const now = await headOf(src, c.branch);
  return { ok: false, why: "sha" in now && now.sha !== head.sha ? "changed" : "refused", message: messageOf(moved.text) };
}

/** Every file (not folder) in a tree, with its blob sha. `truncated` when GitHub cut the list short. */
export async function listTree(src: GitHubSource, tree: string): Promise<{ files: Array<{ path: string; sha: string }>; truncated: boolean }> {
  const body = await getJson(src, `${repoApi(src)}/git/trees/${encodeURIComponent(tree)}?recursive=1`, "the tree");
  if (!isRecord(body) || !Array.isArray(body.tree) || typeof body.truncated !== "boolean") throw badResponse("the tree");
  const files: Array<{ path: string; sha: string }> = [];
  for (const entry of body.tree) {
    if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.type !== "string" || !isSha(entry.sha)) throw badResponse("the tree");
    if (entry.type === "blob") files.push({ path: entry.path, sha: entry.sha });
  }
  return { files, truncated: body.truncated };
}

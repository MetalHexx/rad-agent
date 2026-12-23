import { describe, expect, it } from "vitest";
import { GITHUB_API } from "../../../src/github/client.js";
import { commitFiles, createBranch, deleteFile, listTree, putFile, readFile } from "../../../src/github/files.js";
import { SHA, SHA2, bodyOf, json, kindOf, real, recorder, text, type Call } from "../../support/github-fetch.js";

const OTHER = "1111111111111111111111111111111111111111";
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const REPO = `${GITHUB_API}/repos/Acme/registry`;
/** The file as it is read again after a refusal. */
const current = (sha: string) => json({ type: "file", encoding: "base64", content: b64("x"), sha });

describe("readFile", () => {
  it("decodes the file and returns its blob sha, encoding the path and the ref", async () => {
    const { fetch, calls } = recorder(() => json({ type: "file", encoding: "base64", content: `${b64("héllo\n").slice(0, 4)}\n${b64("héllo\n").slice(4)}`, sha: SHA }));
    expect(await readFile(real(fetch), "docs/a b.md", "feat/x y")).toEqual({ text: "héllo\n", sha: SHA });
    expect(calls[0]!.url).toBe(`${REPO}/contents/docs/a%20b.md?ref=feat%2Fx%20y`);
  });

  it("is undefined when there is no file", async () => {
    expect(await readFile(real(recorder(() => text("", 404)).fetch), "a.md", "main")).toBeUndefined();
  });

  it("throws too-large for a file GitHub will not send inline, and bad-response for a folder or a malformed body", async () => {
    expect(await kindOf(readFile(real(recorder(() => json({ type: "file", encoding: "none", content: "", sha: SHA })).fetch), "a.md", "main"))).toBe("too-large");
    expect(await kindOf(readFile(real(recorder(() => json([{ type: "file" }])).fetch), "dir", "main"))).toBe("bad-response");
    expect(await kindOf(readFile(real(recorder(() => json({ type: "file", encoding: "base64", content: "", sha: "x" })).fetch), "a.md", "main"))).toBe("bad-response");
  });

  it.each(["../x", "a//b", "/a", "a/."])("refuses the path %j before any request", async (path) => {
    const { fetch, calls } = recorder(() => text("", 404));
    expect(await kindOf(readFile(real(fetch), path, "main"))).toBe("bad-response");
    expect(calls).toHaveLength(0);
  });
});

describe("putFile", () => {
  const saved = { content: { sha: OTHER }, commit: { sha: SHA2 } };
  const file = { path: "notes/a b.md", text: "héllo", message: "Add it" };

  it("puts the content as base64 and returns the new blob and commit", async () => {
    const { fetch, calls } = recorder(() => json(saved, 201));
    expect(await putFile(real(fetch), { ...file, branch: "feat/x", sha: SHA })).toEqual({ ok: true, blob: OTHER, commit: SHA2 });
    expect(calls[0]!.method).toBe("PUT");
    expect(calls[0]!.url).toBe(`${REPO}/contents/notes/a%20b.md`);
    expect(bodyOf(calls[0]!)).toEqual({ message: "Add it", content: b64("héllo"), branch: "feat/x", sha: SHA });
  });

  it("names no branch and no sha when it has none, which seeds an empty repo", async () => {
    const { fetch, calls } = recorder(() => json(saved, 201));
    await putFile(real(fetch), file);
    expect(bodyOf(calls[0]!)).toEqual({ message: "Add it", content: b64("héllo") });
  });

  const answers = (refusal: number, now: Response | (() => Response)) => (call: Call) =>
    call.method === "PUT" ? json({ message: "nope" }, refusal) : typeof now === "function" ? now() : now;

  it.each([409, 422])("is changed when a %i follows someone else saving a different blob", async (status) => {
    const { fetch, calls } = recorder(answers(status, () => current(OTHER)));
    const result = await putFile(real(fetch), { ...file, branch: "feat/x", sha: SHA });
    expect(result).toEqual({ ok: false, why: "changed", message: "nope" });
    expect(calls[1]!.url).toBe(`${REPO}/contents/notes/a%20b.md?ref=feat%2Fx`);
  });

  it("is refused when the file still has the blob it expected", async () => {
    const { fetch } = recorder(answers(422, () => current(SHA)));
    expect(await putFile(real(fetch), { ...file, sha: SHA })).toEqual({ ok: false, why: "refused", message: "nope" });
  });

  it("is changed when a new file was created by someone else, and refused when it is still missing", async () => {
    expect(await putFile(real(recorder(answers(422, () => current(OTHER))).fetch), file)).toMatchObject({ ok: false, why: "changed" });
    expect(await putFile(real(recorder(answers(422, () => text("", 404))).fetch), file)).toMatchObject({ ok: false, why: "refused" });
  });

  it("is changed when the file was deleted under an expected blob", async () => {
    expect(await putFile(real(recorder(answers(409, () => text("", 404))).fetch), { ...file, sha: SHA })).toMatchObject({ ok: false, why: "changed" });
  });

  it("throws for any other failure", async () => {
    expect(await kindOf(putFile(real(recorder(() => text("", 403)).fetch), file))).toBe("access");
    expect(await kindOf(putFile(real(recorder(() => text("", 500)).fetch), file))).toBe("bad-response");
  });
});

describe("deleteFile", () => {
  const file = { path: "notes/a b.md", message: "Remove it", branch: "feat/x", sha: SHA };
  const answers = (refusal: number, now: () => Response) => (call: Call) => (call.method === "DELETE" ? json({ message: "nope" }, refusal) : now());

  it("names the blob and the branch, and returns the commit", async () => {
    const { fetch, calls } = recorder(() => json({ content: null, commit: { sha: SHA2 } }));
    expect(await deleteFile(real(fetch), file)).toEqual({ ok: true, commit: SHA2 });
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe(`${REPO}/contents/notes/a%20b.md`);
    expect(bodyOf(calls[0]!)).toEqual({ message: "Remove it", sha: SHA, branch: "feat/x" });
  });

  it.each([409, 422])("is changed when a %i follows someone else saving a different blob", async (status) => {
    const { fetch, calls } = recorder(answers(status, () => current(OTHER)));
    expect(await deleteFile(real(fetch), file)).toEqual({ ok: false, why: "changed", message: "nope" });
    expect(calls[1]!.url).toBe(`${REPO}/contents/notes/a%20b.md?ref=feat%2Fx`);
  });

  it("is changed when the file is already gone", async () => {
    expect(await deleteFile(real(recorder(answers(404, () => text("", 404))).fetch), file)).toMatchObject({ ok: false, why: "changed" });
  });

  it.each([404, 409, 422])("is refused when a %i leaves the file as it was", async (status) => {
    expect(await deleteFile(real(recorder(answers(status, () => current(SHA))).fetch), file)).toEqual({ ok: false, why: "refused", message: "nope" });
  });

  it("throws for any other failure, and for an answer with no commit", async () => {
    expect(await kindOf(deleteFile(real(recorder(() => text("", 403)).fetch), file))).toBe("access");
    expect(await kindOf(deleteFile(real(recorder(() => text("", 500)).fetch), file))).toBe("bad-response");
    expect(await kindOf(deleteFile(real(recorder(() => json({ content: null })).fetch), file))).toBe("bad-response");
  });
});

describe("createBranch", () => {
  const route = (refs: (call: Call) => Response) => (call: Call) => (call.method === undefined ? json({ object: { sha: SHA } }) : refs(call));

  it("reads the source branch's head and creates the new ref from it", async () => {
    const { fetch, calls } = recorder(route(() => json({}, 201)));
    expect(await createBranch(real(fetch), "feat/new", "main")).toBe("created");
    expect(calls[0]!.url).toBe(`${REPO}/git/ref/heads/main`);
    expect(calls[1]!.method).toBe("POST");
    expect(calls[1]!.url).toBe(`${REPO}/git/refs`);
    expect(bodyOf(calls[1]!)).toEqual({ ref: "refs/heads/feat/new", sha: SHA });
  });

  it("says exists for a taken name, and throws for any other 422", async () => {
    expect(await createBranch(real(recorder(route(() => json({ message: "Reference already exists" }, 422))).fetch), "x", "main")).toBe("exists");
    expect(await kindOf(createBranch(real(recorder(route(() => json({ message: "Invalid" }, 422))).fetch), "x", "main"))).toBe("bad-response");
  });

  it("throws not-found for a source branch that is not there, and bad-response for an empty repo", async () => {
    expect(await kindOf(createBranch(real(recorder(() => text("", 404)).fetch), "x", "main"))).toBe("not-found");
    expect(await kindOf(createBranch(real(recorder(() => json({ message: "Git Repository is empty." }, 409)).fetch), "x", "main"))).toBe("bad-response");
  });
});

describe("commitFiles", () => {
  const c = { branch: "feat/x", files: [{ path: "a.md", text: "A" }, { path: "d/b.md", text: "B" }], message: "Change" };

  /** A repo whose branch head is `head` until the PATCH, which answers `patch`; later reads of the head answer `after`. */
  const repo = (patch: Response, after = SHA) => (call: Call, n: number) => {
    if (call.method === "PATCH") return patch;
    if (call.url.endsWith("/git/ref/heads/feat/x")) return json({ object: { sha: n === 1 ? SHA : after } });
    if (call.url.endsWith(`/git/commits/${SHA}`)) return json({ tree: { sha: OTHER } });
    if (call.url.endsWith("/git/trees")) return json({ sha: SHA2 }, 201);
    if (call.url.endsWith("/git/commits")) return json({ sha: "2222222222222222222222222222222222222222" }, 201);
    return text("", 500);
  };

  it("builds one commit on the branch's head and moves the branch to it, without force", async () => {
    const { fetch, calls } = recorder(repo(json({})));
    expect(await commitFiles(real(fetch), c)).toEqual({ ok: true, commit: "2222222222222222222222222222222222222222" });
    expect(calls.map((call) => `${call.method ?? "GET"} ${call.url.slice(REPO.length)}`)).toEqual([
      "GET /git/ref/heads/feat/x",
      `GET /git/commits/${SHA}`,
      "POST /git/trees",
      "POST /git/commits",
      "PATCH /git/refs/heads/feat/x",
    ]);
    expect(bodyOf(calls[2]!)).toEqual({
      base_tree: OTHER,
      tree: [
        { path: "a.md", mode: "100644", type: "blob", content: "A" },
        { path: "d/b.md", mode: "100644", type: "blob", content: "B" },
      ],
    });
    expect(bodyOf(calls[3]!)).toEqual({ message: "Change", tree: SHA2, parents: [SHA] });
    expect(bodyOf(calls[4]!)).toEqual({ sha: "2222222222222222222222222222222222222222", force: false });
  });

  it.each([403, 409, 422])("is changed when a %i follows the branch moving on", async (status) => {
    const result = await commitFiles(real(recorder(repo(json({ message: "not a fast forward" }, status), OTHER)).fetch), c);
    expect(result).toEqual({ ok: false, why: "changed", message: "not a fast forward" });
  });

  it("is refused when the branch's head is still the one it built on", async () => {
    expect(await commitFiles(real(recorder(repo(json({ message: "protected" }, 403))).fetch), c)).toEqual({ ok: false, why: "refused", message: "protected" });
  });

  it("is refused, not thrown, for an empty repo", async () => {
    expect(await commitFiles(real(recorder(() => json({ message: "Git Repository is empty." }, 409)).fetch), c)).toEqual({
      ok: false,
      why: "refused",
      message: "Git Repository is empty.",
    });
  });
});

describe("listTree", () => {
  it("lists the files with their blobs and leaves out folders", async () => {
    const { fetch, calls } = recorder(() =>
      json({ truncated: false, tree: [{ path: "d", type: "tree", sha: SHA }, { path: "d/a.md", type: "blob", sha: SHA2 }] }),
    );
    expect(await listTree(real(fetch), "feat/x")).toEqual({ files: [{ path: "d/a.md", sha: SHA2 }], truncated: false });
    expect(calls[0]!.url).toBe(`${REPO}/git/trees/feat%2Fx?recursive=1`);
  });

  it("reports a truncated list, and rejects a malformed one", async () => {
    expect(await listTree(real(recorder(() => json({ truncated: true, tree: [] })).fetch), SHA)).toEqual({ files: [], truncated: true });
    expect(await kindOf(listTree(real(recorder(() => json({ tree: [] })).fetch), SHA))).toBe("bad-response");
  });
});

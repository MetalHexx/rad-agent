import { describe, expect, it } from "vitest";
import { GITHUB_API } from "../../../src/github/client.js";
import { commentOnPull, deleteBranch, fetchPull, fetchPullFiles, mergePull, openPull, requestReviews, submitReview, updatePull } from "../../../src/github/pulls.js";
import { HOSTILE } from "../../support/registry-fixtures.js";
import { INERT, SHA, bodyOf, json, kindOf, real, recorder, text } from "../../support/github-fetch.js";

describe("openPull", () => {
  const pr = { title: "T", body: "B", head: "h", base: "main" };

  it("posts the pull request as JSON and returns only its number", async () => {
    const { fetch, calls: seen } = recorder(() => json({ number: 12, html_url: "https://evil.example/pull/12" }, 201));
    expect(await openPull(real(fetch), pr)).toBe(12);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls`);
    expect(seen[0]!.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(seen[0]!.body!)).toEqual({ title: "T", head: "h", base: "main", body: "B" });
  });

  it("rejects a body without a positive integer number", async () => {
    for (const number of [0, "12", 1.5, undefined]) {
      expect(await kindOf(openPull(real(recorder(() => json({ number }, 201)).fetch), pr))).toBe("bad-response");
    }
  });

  it("treats a rejected pull request (422) as a bad response", async () => {
    expect(await kindOf(openPull(real(recorder(() => json({ message: "x" }, 422)).fetch), pr))).toBe("bad-response");
  });
});

describe("fetchPull", () => {
  const body = { number: 4, state: "open", merged: false, head: { sha: SHA }, base: { ref: "main" } };

  it("reads the state, head and base", async () => {
    expect(await fetchPull(real(recorder(() => json(body)).fetch), 4)).toEqual({ number: 4, state: "open", merged: false, headSha: SHA, base: "main" });
  });

  it("also reads the head branch and whether it is in the same repo, when GitHub says", async () => {
    const same = { ...body, head: { sha: SHA, ref: "rad-agent/add-x-20261212-080000", repo: { id: 7 } }, base: { ref: "main", repo: { id: 7 } } };
    expect(await fetchPull(real(recorder(() => json(same)).fetch), 4)).toMatchObject({ headRef: "rad-agent/add-x-20261212-080000", sameRepo: true });
    const fork = { ...same, head: { ...same.head, repo: { id: 8 } } };
    expect(await fetchPull(real(recorder(() => json(fork)).fetch), 4)).toMatchObject({ headRef: "rad-agent/add-x-20261212-080000", sameRepo: false });
  });

  it("leaves the branch and repo out when GitHub does not say, including a head repo that was deleted", async () => {
    const gone = { ...body, head: { sha: SHA, ref: "rad-agent/add-x-20261212-080000", repo: null }, base: { ref: "main", repo: { id: 7 } } };
    const pull = await fetchPull(real(recorder(() => json(gone)).fetch), 4);
    expect(pull.headRef).toBe("rad-agent/add-x-20261212-080000");
    expect(pull).not.toHaveProperty("sameRepo");
    const bare = await fetchPull(real(recorder(() => json({ ...body, head: { sha: SHA, ref: "" } })).fetch), 4);
    expect(bare).not.toHaveProperty("headRef");
    expect(bare).not.toHaveProperty("sameRepo");
  });

  it.each([
    ["a state we do not know", { ...body, state: "draft" }],
    ["a head that is not a sha", { ...body, head: { sha: "abc" } }],
    ["no base", { ...body, base: {} }],
    ["no merged flag", { ...body, merged: undefined }],
  ])("rejects %s", async (_name, bad) => {
    expect(await kindOf(fetchPull(real(recorder(() => json(bad)).fetch), 4))).toBe("bad-response");
  });
});

describe("fetchPullFiles", () => {
  it("lists both names of a rename once, across pages", async () => {
    const page1 = Array.from({ length: 100 }, (_v, i) => ({ filename: `f${i}.md` }));
    const { fetch, calls: seen } = recorder((call) =>
      call.url.endsWith("page=1") ? json(page1) : json([{ filename: "new.md", previous_filename: "old.md" }, { filename: "f1.md" }]),
    );
    const files = await fetchPullFiles(real(fetch), 4);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.url).toContain("/pulls/4/files?per_page=100&page=1");
    expect(files).toHaveLength(102);
    expect(files).toEqual(expect.arrayContaining(["new.md", "old.md"]));
  });

  it("refuses a list that fills every page it may read, rather than return a partial one", async () => {
    const full = Array.from({ length: 100 }, (_v, i) => ({ filename: `f${i}` }));
    const { fetch, calls: seen } = recorder(() => json(full));
    expect(await kindOf(fetchPullFiles(real(fetch), 4))).toBe("too-large");
    expect(seen).toHaveLength(3);
  });

  it("rejects a malformed list", async () => {
    expect(await kindOf(fetchPullFiles(real(recorder(() => json({})).fetch), 4))).toBe("bad-response");
    expect(await kindOf(fetchPullFiles(real(recorder(() => json([{ name: "x" }])).fetch), 4))).toBe("bad-response");
  });
});

describe("deleteBranch", () => {
  it("deletes the branch ref, encoding each segment, and maps 204 to ok", async () => {
    const { fetch, calls: seen } = recorder(() => new Response(null, { status: 204 }));
    expect(await deleteBranch(real(fetch), "rad-agent/add-x y-20261212-080000")).toEqual({ ok: true });
    expect(seen[0]!.method).toBe("DELETE");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/git/refs/heads/rad-agent/add-x%20y-20261212-080000`);
    expect(seen[0]!.body).toBeUndefined();
  });

  it("returns a 422 as a value with its message, which says whether the branch is already gone", async () => {
    expect(await deleteBranch(real(recorder(() => json({ message: "Reference does not exist" }, 422)).fetch), "rad-agent/x")).toEqual({
      ok: false,
      status: 422,
      message: "Reference does not exist",
    });
    const hostile = await deleteBranch(real(recorder(() => json({ message: HOSTILE }, 422)).fetch), "rad-agent/x");
    expect(hostile).toMatchObject({ ok: false, status: 422 });
    expect(!hostile.ok && hostile.message).toMatch(INERT);
    expect(await deleteBranch(real(recorder(() => text("<html>", 422)).fetch), "rad-agent/x")).toEqual({ ok: false, status: 422, message: "" });
  });

  it.each(["../../../orgs/x", "x/../../y", "x/./y", "x//y", "/x", "x/", "..", "."])("refuses %j before any request, since a URL would normalise it into another path", async (branch) => {
    const { fetch, calls: seen } = recorder(() => new Response(null, { status: 204 }));
    expect(await kindOf(deleteBranch(real(fetch), branch))).toBe("bad-response");
    expect(seen).toHaveLength(0);
  });

  it("throws for a refusal, a missing branch route and any other failure", async () => {
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 403)).fetch), "rad-agent/x"))).toBe("access");
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 404)).fetch), "rad-agent/x"))).toBe("not-found");
    expect(await kindOf(deleteBranch(real(recorder(() => text("", 500)).fetch), "rad-agent/x"))).toBe("bad-response");
  });
});

describe("mergePull", () => {
  it("puts the method and the head it expects as JSON and maps 200 to ok", async () => {
    const { fetch, calls: seen } = recorder(() => json({ merged: true }));
    expect(await mergePull(real(fetch), 7, "squash", SHA)).toEqual({ ok: true });
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls/7/merge`);
    expect(JSON.parse(seen[0]!.body!)).toEqual({ merge_method: "squash", sha: SHA });
  });

  it.each([405, 409, 422])("returns GitHub's %i refusal with its message as one inert line", async (status) => {
    const result = await mergePull(real(recorder(() => json({ message: HOSTILE + "x".repeat(300) }, status)).fetch), 7, "merge", SHA);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(status);
    expect([...result.message].length).toBeLessThanOrEqual(160);
    expect(result.message).toMatch(INERT);
  });

  it("keeps the status when the refusal has no usable body", async () => {
    expect(await mergePull(real(recorder(() => text("<html>", 405)).fetch), 7, "merge", SHA)).toEqual({ ok: false, status: 405, message: "" });
  });

  it("throws for any other failure", async () => {
    expect(await kindOf(mergePull(real(recorder(() => text("", 500)).fetch), 7, "merge", SHA))).toBe("bad-response");
    expect(await kindOf(mergePull(real(recorder(() => text("", 403)).fetch), 7, "merge", SHA))).toBe("access");
  });
});

describe("mergePull with words", () => {
  it("sends the commit title and message only when given", async () => {
    const plain = recorder(() => json({ merged: true }));
    await mergePull(real(plain.fetch), 7, "squash", SHA);
    expect(bodyOf(plain.calls[0]!)).toEqual({ merge_method: "squash", sha: SHA });

    const worded = recorder(() => json({ merged: true }));
    await mergePull(real(worded.fetch), 7, "squash", SHA, { title: "T", message: "M" });
    expect(bodyOf(worded.calls[0]!)).toEqual({ merge_method: "squash", sha: SHA, commit_title: "T", commit_message: "M" });
  });
});

describe("updatePull", () => {
  it("patches only what it is given", async () => {
    const { fetch, calls } = recorder(() => json({}));
    await updatePull(real(fetch), 9, { title: "New", state: "closed" });
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls/9`);
    expect(bodyOf(calls[0]!)).toEqual({ title: "New", state: "closed" });
  });

  it("throws for a refusal", async () => {
    expect(await kindOf(updatePull(real(recorder(() => text("", 403)).fetch), 9, { body: "b" }))).toBe("access");
    expect(await kindOf(updatePull(real(recorder(() => text("", 422)).fetch), 9, { body: "b" }))).toBe("bad-response");
  });
});

describe("requestReviews", () => {
  it("asks for all the logins at once and returns them when accepted", async () => {
    const { fetch, calls } = recorder(() => json({}, 201));
    expect(await requestReviews(real(fetch), 4, ["ann", "bo"])).toEqual(["ann", "bo"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls/4/requested_reviewers`);
    expect(bodyOf(calls[0]!)).toEqual({ reviewers: ["ann", "bo"] });
  });

  it("retries a refused batch one login at a time and returns the ones GitHub accepted", async () => {
    const { fetch, calls } = recorder((call) => {
      const reviewers = (bodyOf(call) as { reviewers: string[] }).reviewers;
      return reviewers.length > 1 || reviewers[0] === "nobody" ? json({ message: "x" }, 422) : json({}, 201);
    });
    expect(await requestReviews(real(fetch), 4, ["ann", "nobody", "bo"])).toEqual(["ann", "bo"]);
    expect(calls.map((call) => (bodyOf(call) as { reviewers: string[] }).reviewers)).toEqual([["ann", "nobody", "bo"], ["ann"], ["nobody"], ["bo"]]);
  });

  it("accepts nobody from a refused single login, and asks for nothing without logins", async () => {
    expect(await requestReviews(real(recorder(() => json({}, 422)).fetch), 4, ["nobody"])).toEqual([]);
    const none = recorder(() => json({}, 201));
    expect(await requestReviews(real(none.fetch), 4, [])).toEqual([]);
    expect(none.calls).toHaveLength(0);
  });
});

describe("submitReview", () => {
  it("posts the event for the commit, with the body when given", async () => {
    const { fetch, calls } = recorder(() => json({}));
    expect(await submitReview(real(fetch), 4, { event: "REQUEST_CHANGES", body: "No", commit: SHA })).toEqual({ ok: true });
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/pulls/4/reviews`);
    expect(bodyOf(calls[0]!)).toEqual({ commit_id: SHA, event: "REQUEST_CHANGES", body: "No" });
    await submitReview(real(fetch), 4, { event: "APPROVE", commit: SHA });
    expect(bodyOf(calls[1]!)).toEqual({ commit_id: SHA, event: "APPROVE" });
  });

  it("returns a 422 as a value with its message as one inert line", async () => {
    const result = await submitReview(real(recorder(() => json({ message: HOSTILE }, 422)).fetch), 4, { event: "APPROVE", commit: SHA });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(INERT);
  });

  it("throws for any other failure", async () => {
    expect(await kindOf(submitReview(real(recorder(() => text("", 403)).fetch), 4, { event: "APPROVE", commit: SHA }))).toBe("access");
  });
});

describe("commentOnPull", () => {
  it("posts the comment to the pull request's conversation", async () => {
    const { fetch, calls } = recorder(() => json({}, 201));
    await commentOnPull(real(fetch), 4, "hello");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${GITHUB_API}/repos/Acme/registry/issues/4/comments`);
    expect(bodyOf(calls[0]!)).toEqual({ body: "hello" });
  });
});

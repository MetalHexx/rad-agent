import { describe, expect, it } from "vitest";
import { GitHubError } from "../../../src/github/client.js";
import { putFile, readFile } from "../../../src/github/files.js";
import { requestReviews } from "../../../src/github/pulls.js";
import { accept, askToLook, decline, requestChanges, submit } from "../../../src/work/decide.js";
import { documentPathOf, branchOf } from "../../../src/work/id.js";
import { actionsFor, fetchItem } from "../../../src/work/item.js";
import { saveWork, startWork } from "../../../src/work/save.js";
import { changesRequested, declineMessage, requestChangesMessage } from "../../../src/work/words.js";
import { DAY, SOLO, TEAM, read, seed, setup, type Harness } from "./harness.js";

const ID = "2026-12-17-claim-status";
const merges = (h: Harness) => h.world.requests.filter((r) => r.method === "PUT" && r.path.endsWith("/merge"));
const reviewEvents = (h: Harness) => h.world.requests.filter((r) => r.method === "POST" && r.path.endsWith("/reviews")).map((r) => (r.body as { event: string }).event);

/** Erin starts "Claim status" and submits it. */
async function submittedByErin(h: Harness) {
  h.as("erin-ng");
  const started = await startWork(h.src, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n", domains: ["claims"] }, DAY);
  if (!started.ok) throw new Error(started.text);
  const submitted = await submit(started.item, h.env());
  if (!submitted.ok) throw new Error(submitted.text);
  return read(h, ID);
}

describe("the whole cycle on GitHub", () => {
  it.each([0, 1])("start, submit, request changes, revise, submit again and accept, where main needs %i approvals", async (approvals) => {
    const h = setup({ approvals });
    h.as("erin-ng");
    const draft = await startWork(h.src, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n", domains: ["claims"] }, DAY);
    if (!draft.ok) throw new Error(draft.text);
    expect(draft.item).toMatchObject({ id: ID, state: "draft", author: "erin-ng" });
    expect(actionsFor(draft.item)).toEqual(["submit", "revise", "github", "close"]);
    expect(h.repo.branches()).toContain(`work/${ID}`);
    expect(h.repo.file(documentPathOf(ID), "main")).toBeUndefined();

    const submitted = await submit(draft.item, h.env());
    expect(submitted).toEqual({ ok: true, text: expect.stringMatching(/^Submitted to dana-reyes and sam-ortiz\. .*\/pull\/1$/) });
    const waiting = await read(h, ID);
    expect(waiting.state).toBe("waiting");
    expect(h.repo.pulls[0]).toMatchObject({ author: "erin-ng", head: `work/${ID}`, base: "main", requested: ["dana-reyes", "sam-ortiz"] });
    expect(h.repo.pulls[0]!.body).toContain(`/blob/work/${ID}/${documentPathOf(ID)}`);

    h.as("dana-reyes");
    const asDana = await read(h, ID);
    expect(actionsFor(asDana)).toEqual(["accept", "request-changes", "ask", "decline", "github", "close"]);
    const requested = await requestChanges(asDana, ["Say what counts as a claim", "Name an owner"], h.env());
    expect(requested).toEqual({ ok: true, text: changesRequested("erin-ng", asDana.url) });
    expect(h.repo.pulls[0]!.reviews.at(-1)).toMatchObject({ user: "dana-reyes", state: "CHANGES_REQUESTED", body: "1. Say what counts as a claim\n2. Name an owner", commit: h.repo.head(`work/${ID}`) });

    h.as("erin-ng");
    const back = await read(h, ID);
    expect(back).toMatchObject({ state: "needs-revision", revised: false, requested: [{ by: "dana-reyes", text: "1. Say what counts as a claim\n2. Name an owner" }] });
    expect(actionsFor(back)).toEqual(["revise", "ask", "github", "close"]);

    const revised = await saveWork(h.src, { id: ID, blob: back.blob }, { title: "Claim status", body: "# Claim status\n\nA claim is a request for payment.\n", domains: ["claims"] });
    if (!revised.ok) throw new Error(revised.text);
    expect(revised.item).toMatchObject({ state: "needs-revision", revised: true, before: back.text });
    expect(actionsFor(revised.item)[0]).toBe("submit");

    const again = await submit(revised.item, h.env());
    expect(again.ok).toBe(true);
    expect(h.repo.pulls[0]!.requested).toContain("dana-reyes");

    h.as("dana-reyes");
    const ready = await read(h, ID);
    expect(ready).toMatchObject({ state: "waiting", standing: [], needsApproval: true, strays: false });
    expect(ready).toMatchObject({ requested: back.requested, revised: true, before: back.text });
    expect(actionsFor(ready)).toEqual(["accept", "request-changes", "ask", "decline", "github", "close"]);
    const accepted = await accept(ready, h.env());
    expect(accepted.ok).toBe(true);
    expect(reviewEvents(h)).toEqual(["REQUEST_CHANGES", "APPROVE"]);
    expect(merges(h)).toHaveLength(1);
    expect(merges(h)[0]!.body).toMatchObject({ sha: ready.head, merge_method: "squash", commit_title: "Claim status" });
    expect(h.repo.file(documentPathOf(ID), "main")).toContain("A claim is a request for payment.");
    expect(h.repo.branches()).not.toContain(`work/${ID}`);
    expect(h.repo.pulls[0]!.body).toContain(`/blob/main/${documentPathOf(ID)}`);

    const done = await read(h, ID);
    expect(done).toMatchObject({ state: "accepted", decided: { by: "dana-reyes", productOwner: true } });
    expect(done.text).toBe(revised.item.text);
    expect(done).toMatchObject({ waitingOn: [], standing: [], revised: false });
    expect(done.requested).toEqual([]);
    expect(done.history.map((row) => row.what)).toEqual(["submitted", "requested changes", "revised", "submitted again", "accepted"]);
    expect(h.world.unexpected).toEqual([]);
  });

  it.each([0, 1])("an owner who requested changes and revised it themselves accepts it at once, where main needs %i approvals", async (approvals) => {
    const h = setup({ approvals });
    await submittedByErin(h);
    h.as("dana-reyes");
    expect((await requestChanges(await read(h, ID), ["Say what counts as a claim"], h.env())).ok).toBe(true);
    const back = await read(h, ID);
    const revised = await saveWork(h.src, { id: ID, blob: back.blob }, { title: "Claim status", body: "# Claim status\n\nA claim is a request for payment.\n", domains: ["claims"] });
    if (!revised.ok) throw new Error(revised.text);
    expect(revised.item).toMatchObject({ state: "needs-revision", revised: true, standing: ["dana-reyes"] });
    expect(actionsFor(revised.item)).toEqual(["accept", "revise", "ask", "decline", "github", "close"]);

    expect((await accept(revised.item, h.env())).ok).toBe(true);
    expect(reviewEvents(h)).toEqual(["REQUEST_CHANGES", "APPROVE"]);
    expect(h.repo.pulls[0]).toMatchObject({ merged: true });
    expect(h.repo.file(documentPathOf(ID), "main")).toContain("A claim is a request for payment.");
    expect(await read(h, ID)).toMatchObject({ state: "accepted", decided: { by: "dana-reyes", productOwner: true } });
    expect(h.world.unexpected).toEqual([]);
  });

  it("does not accept for the owner who requested changes when the author made the revision: they look again first", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    await requestChanges(await read(h, ID), ["Say what counts as a claim"], h.env());
    h.as("erin-ng");
    const back = await read(h, ID);
    const revised = await saveWork(h.src, { id: ID, blob: back.blob }, { title: "Claim status", body: "# Claim status\n\nA claim is a request for payment.\n", domains: ["claims"] });
    if (!revised.ok) throw new Error(revised.text);

    h.as("dana-reyes");
    const asDana = await read(h, ID);
    expect(actionsFor(asDana)).toEqual(["submit", "revise", "ask", "decline", "github", "close"]);
    expect(await accept(asDana, h.env())).toMatchObject({ ok: false, text: expect.stringContaining("can't accept") });
    expect(merges(h)).toHaveLength(0);
  });

  it("starts and accepts by one product owner alone", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    expect(actionsFor(started.item)).toEqual(["accept", "revise", "github", "close"]);
    const result = await accept(started.item, h.env());
    expect(result.ok).toBe(true);
    expect(h.repo.pulls[0]).toMatchObject({ merged: true, requested: [] });
    expect(h.repo.file(documentPathOf(ID), "main")).toContain("title: Claim status");
    expect(await read(h, ID)).toMatchObject({ state: "accepted" });
  });

  it("looks again when the new pull request lists no files yet, then accepts", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    h.repo.filesNotReady = 2;
    expect((await accept(started.item, h.env())).ok).toBe(true);
    expect(h.sleeps).toEqual([1000]);
    expect(h.repo.pulls[0]!.merged).toBe(true);
  });

  it("refuses when GitHub never lists the files", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    h.repo.filesNotReady = 99;
    const result = await accept(started.item, h.env());
    expect(result.ok).toBe(false);
    expect(h.sleeps).toEqual([1000, 1000, 1000]);
    expect(merges(h)).toHaveLength(0);
  });
});

describe("what is refused", () => {
  it("deciding after the text changed, with the newer item", async () => {
    const h = setup();
    const waiting = await submittedByErin(h);
    h.as("dana-reyes");
    const read1 = await read(h, ID);
    h.as("erin-ng");
    const saved = await saveWork(h.src, { id: ID, blob: waiting.blob }, { title: "Claim status", body: "Something else\n" });
    expect(saved.ok).toBe(true);
    h.as("dana-reyes");
    const refused = { "Not accepted.": await accept(read1, h.env()), "Nothing was sent.": await requestChanges(read1, ["No"], h.env()), "Not declined.": await decline(read1, "No", h.env()) };
    for (const [what, result] of Object.entries(refused)) {
      const text = `${what} This changed since you last looked at it. The new version is below.`;
      expect(result).toEqual({ ok: false, text, changed: expect.objectContaining({ id: ID, text: expect.stringContaining("Something else") }) });
    }
    expect(merges(h)).toHaveLength(0);
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", reviews: [] });
    expect(h.repo.pulls[0]!.comments).toEqual([]);
  });

  it("a new head with the same text is fine, and is the one pinned", async () => {
    const h = setup();
    const waiting = await submittedByErin(h);
    h.as("dana-reyes");
    const before = await read(h, ID);
    await putFile(h.src, { path: "work/2026/readme.txt", text: "more\n", message: "x", branch: branchOf(ID) });
    const moved = await read(h, ID);
    expect(moved.blob).toBe(waiting.blob);
    expect(moved.head).not.toBe(before.head);
    expect(moved.strays).toBe(true);
    expect((await requestChanges(before, ["Be clearer"], h.env())).ok).toBe(true);
    expect(h.repo.pulls[0]!.reviews[0]!.commit).toBe(moved.head);
  });

  it("a commit that lands in the same moment, though what the intent says is the same", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const read1 = await read(h, ID);
    // A person's review is refused by GitHub once the head is another one.
    const src = { ...h.src, fetch: (async (url, init) => {
      if (String(url).endsWith("/reviews")) h.repo.write(`work/2026/${ID}/intent.md`, read1.text, branchOf(ID));
      return h.world.fetch(url, init);
    }) as typeof h.src.fetch };
    const refused = await requestChanges(read1, ["Name an owner"], { ...h.env(), src });
    expect(refused).toEqual({ ok: false, text: "Nothing was sent. It was saved again at the same moment. What it says is the same, so try again.", changed: expect.objectContaining({ blob: read1.blob }) });
    expect(h.repo.pulls[0]!.reviews).toEqual([]);
  });

  it("other files come with it than the person was shown", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const alone = await read(h, ID);
    h.repo.write(`work/2026/${ID}/spec.md`, "The spec\n", branchOf(ID));
    const refused = await accept(alone, h.env());
    expect(refused).toMatchObject({ ok: false, changed: { otherFiles: ["spec.md"], strays: false } });
    expect(merges(h)).toHaveLength(0);
    const withSpec = await read(h, ID);
    h.repo.write(`work/2026/${ID}/spec.md`, "Another spec\n", branchOf(ID));
    expect(await accept(withSpec, h.env()), "the file, not only its name").toMatchObject({ ok: false, changed: { otherFiles: ["spec.md"] } });
    expect(merges(h)).toHaveLength(0);
    expect((await accept(await read(h, ID), h.env())).ok).toBe(true);
    expect(h.repo.file(`work/2026/${ID}/spec.md`, "main")).toBe("Another spec\n");
    expect((await read(h, ID)).otherFiles).toEqual([]);
  });

  it("other files come with a draft, which nobody can know before it has a pull request", async () => {
    const h = setup();
    await seed(h, ID, { title: "Claim status", author: "dana-reyes", submitted: false });
    h.repo.write(`work/2026/${ID}/spec.md`, "The spec\n", branchOf(ID));
    h.as("dana-reyes");
    expect(await accept(await read(h, ID), h.env())).toMatchObject({ ok: false, changed: { state: "waiting", otherFiles: ["spec.md"] } });
    expect(merges(h)).toHaveLength(0);
    expect((await accept(await read(h, ID), h.env())).ok).toBe(true);
  });

  it("deciding after losing the role", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const asOwner = await read(h, ID);
    h.repo.write("team/team.yml", TEAM.replace("github: dana-reyes\n    roles: [product-owner]", "github: dana-reyes\n    roles: []"));
    for (const result of [await accept(asOwner, h.env()), await requestChanges(asOwner, ["No"], h.env()), await decline(asOwner, "No", h.env())]) {
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty("changed");
    }
    expect(merges(h)).toHaveLength(0);
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", reviews: [] });
  });

  it("a decision someone else made", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("sam-ortiz");
    const bySam = await read(h, ID);
    h.as("dana-reyes");
    expect((await accept(await read(h, ID), h.env())).ok).toBe(true);
    h.as("sam-ortiz");
    const late = await decline(bySam, "Too late", h.env());
    expect(late).toMatchObject({ ok: false, text: expect.stringContaining("already accepted by dana-reyes") });
    expect(h.repo.pulls[0]!.comments).toEqual([]);
  });

  it("accepting a pull request that also edits the team file", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    const team = await readFile(h.src, "team/team.yml", branchOf(ID));
    await putFile(h.src, { path: "team/team.yml", text: `${SOLO}  - name: Mallory\n    github: mallory\n    roles: [product-owner]\n`, message: "x", branch: branchOf(ID), sha: team!.sha });
    const result = await accept(started.item, h.env());
    expect(result.ok).toBe(false);
    expect(merges(h)).toHaveLength(0);
    expect(h.repo.file("team/team.yml", "main")).toBe(SOLO);
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", merged: false });
  });

  it("saving over a newer version", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "Claim status", body: "One\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    const second = await saveWork(h.src, { id: ID, blob: started.item.blob }, { title: "Claim status", body: "Two\n" });
    expect(second.ok).toBe(true);
    const commits = h.repo.commitCount(`work/${ID}`);
    const stale = await saveWork(h.src, { id: ID, blob: started.item.blob }, { title: "Claim status", body: "Three\n" });
    expect(stale).toMatchObject({ ok: false, newer: { id: ID, text: expect.stringContaining("Two") } });
    expect(h.repo.commitCount(`work/${ID}`)).toBe(commits);
    expect(h.repo.file(documentPathOf(ID), `work/${ID}`)).toContain("Two");
  });

  it("a save that loses the race at GitHub is a failure with the newer item, never an overwrite", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "Claim status", body: "One\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    let raced = false;
    const racing = {
      ...h.src,
      fetch: async (url: string, init: Parameters<typeof h.world.fetch>[1]) => {
        if (!raced && init.method === "PUT" && url.includes("/contents/")) {
          raced = true;
          h.repo.write(documentPathOf(ID), "someone else\n", `work/${ID}`);
        }
        return h.world.fetch(url, init);
      },
    };
    const lost = await saveWork(racing, { id: ID, blob: started.item.blob }, { title: "Claim status", body: "Two\n" });
    expect(lost).toMatchObject({ ok: false, newer: { text: "someone else\n" } });
    expect(h.repo.file(documentPathOf(ID), `work/${ID}`)).toBe("someone else\n");
  });
});

describe("a protected main branch", () => {
  it("the person's approval is enough", async () => {
    const h = setup({ approvals: 1 });
    await submittedByErin(h);
    h.as("dana-reyes");
    const result = await accept(await read(h, ID), h.env());
    expect(result.ok).toBe(true);
    expect(reviewEvents(h)).toEqual(["APPROVE"]);
    expect(h.repo.pulls[0]).toMatchObject({ merged: true });
    expect(h.sleeps).toEqual([]);
  });

  it("the person's approval is recorded but isn't enough: the other owners are asked, nothing is merged", async () => {
    const h = setup({ approvals: 2 });
    await submittedByErin(h);
    h.repo.pulls[0]!.requested = [];
    h.as("dana-reyes");
    const result = await accept(await read(h, ID), h.env());
    expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/approval is recorded.*sam-ortiz/) });
    expect(reviewEvents(h)).toEqual(["APPROVE"]);
    expect(merges(h)).toHaveLength(3);
    expect(h.sleeps).toEqual([1000, 1000]);
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", merged: false, requested: ["sam-ortiz"] });
    expect(h.repo.pulls[0]!.reviews.map((r) => [r.user, r.state])).toEqual([["dana-reyes", "APPROVED"]]);
  });

  it("an owner who can't approve their own and has no one else to ask is told so", async () => {
    const h = setup({ approvals: 1, team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    const result = await accept(started.item, h.env());
    expect(result).toMatchObject({ ok: false, text: expect.stringContaining("no other product owner") });
    expect(reviewEvents(h)).toEqual([]);
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", requested: [] });
  });

  it("a merge that is only slow to be ready is tried again", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    h.repo.mergeNotReady = 2;
    expect((await accept(await read(h, ID), h.env())).ok).toBe(true);
    expect(merges(h)).toHaveLength(3);
  });

  it("a head that moved after the check is never merged", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const ready = await read(h, ID);
    let moved = false;
    const racing = {
      ...h.src,
      fetch: async (url: string, init: Parameters<typeof h.world.fetch>[1]) => {
        if (!moved && init.method === "PUT" && url.endsWith("/merge")) {
          moved = true;
          h.repo.write("work/2026/other.txt", "x", `work/${ID}`);
        }
        return h.world.fetch(url, init);
      },
    };
    const result = await accept(ready, { ...h.env(), src: racing });
    expect(result).toMatchObject({ ok: false, changed: { id: ID } });
    expect(h.repo.pulls[0]!.merged).toBe(false);
  });
});

describe("requesting changes, declining and asking", () => {
  it("requesting changes needs at least one", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    expect((await requestChanges(await read(h, ID), [" ", ""], h.env())).ok).toBe(false);
    expect(h.repo.pulls[0]!.reviews).toEqual([]);
  });

  it("an owner's own draft is accepted, not submitted", async () => {
    const h = setup({ team: SOLO });
    h.as("dana-reyes");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    expect((await submit(started.item, h.env())).ok).toBe(false);
    const own = await fetchItem(h.src, ID);
    expect(own?.state).toBe("draft");
  });

  it("posts the changes and the reason as the person is shown them, however long or odd they are", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const [changes, reason] = [[`${"x".repeat(700)}`, "  two\r\n lines\u200b ", "\u200b"], `${"y".repeat(1500)}\u0007`];
    expect((await requestChanges(await read(h, ID), changes, h.env())).ok).toBe(true);
    expect((await decline(await read(h, ID), reason, h.env())).ok).toBe(true);
    const [pull] = h.repo.pulls;
    expect(requestChangesMessage("Claim status", changes)).toBe(`This posts the list on GitHub under your name, for "Claim status":\n${pull!.reviews[0]!.body}`);
    expect(`Declined: ${declineMessage("Claim status", reason).split(" because: ")[1]}`).toBe(pull!.comments[0]!.body);
  });

  it("decline leaves the reason, closes and removes the branch", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const waiting = await read(h, ID);
    expect((await decline(waiting, "  ", h.env())).ok).toBe(false);
    expect(h.repo.pulls[0]!.state).toBe("open");
    expect((await decline(waiting, "Not this year", h.env())).ok).toBe(true);
    expect(h.repo.pulls[0]).toMatchObject({ state: "closed", merged: false, comments: [{ user: "dana-reyes", body: "Declined: Not this year" }] });
    expect(h.repo.branches()).not.toContain(`work/${ID}`);
    const declined = await read(h, ID);
    expect(declined).toMatchObject({ state: "declined", decided: { by: "dana-reyes", productOwner: true, reason: "Not this year" } });
    expect(declined.text).toBe(waiting.text);
    expect(actionsFor(declined)).toEqual(["ask", "github", "close"]);
  });

  it("says so when closing fails after the reason was left", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const waiting = await read(h, ID);
    const failing = { ...h.src, fetch: (url: string, init: Parameters<typeof h.world.fetch>[1]) => (init.method === "PATCH" ? Promise.reject(new Error("down")) : h.world.fetch(url, init)) };
    const result = await decline(waiting, "No", { ...h.env(), src: failing });
    expect(result).toMatchObject({ ok: false, text: expect.stringContaining("not declined yet") });
    expect(h.repo.pulls[0]).toMatchObject({ state: "open", comments: [{ body: "Declined: No" }] });
    expect(h.repo.branches()).toContain(`work/${ID}`);
  });

  it("asking: a draft, the author and a standing request are refused; others are asked, with the note", async () => {
    const h = setup();
    h.as("erin-ng");
    const started = await startWork(h.src, { title: "Claim status", body: "Text\n" }, DAY);
    if (!started.ok) throw new Error(started.text);
    h.as("sam-ortiz");
    const draft = await askToLook(await read(h, ID), "dana-reyes", undefined, h.env());
    expect(draft).toMatchObject({ ok: false, text: expect.stringContaining("Submit it first") });
    expect(h.repo.pulls).toHaveLength(0);

    await submit(started.item, { ...h.env(), src: h.as("erin-ng") });
    h.as("erin-ng");
    expect((await askToLook(await read(h, ID), "erin-ng", undefined, h.env())).ok).toBe(false);

    h.as("dana-reyes");
    expect((await requestChanges(await read(h, ID), ["Be clearer"], h.env())).ok).toBe(true);
    const toRevise = await read(h, ID);
    h.as("sam-ortiz");
    const standing = await askToLook(toRevise, "dana-reyes", "please look", h.env());
    expect(standing).toMatchObject({ ok: false, text: expect.stringContaining("Submit it instead") });
    expect(h.repo.pulls[0]!.requested).toEqual(["sam-ortiz"]);
    expect(h.repo.pulls[0]!.comments).toEqual([]);

    const fresh = await askToLook(toRevise, "@sam-ortiz", "Could you check the wording?", h.env());
    expect(fresh.ok).toBe(true);
    expect(h.repo.pulls[0]!.comments).toEqual([{ user: "sam-ortiz", body: "@sam-ortiz Could you check the wording?", at: expect.any(String) }]);

    h.as("erin-ng");
    const again = await submit((await saveWork(h.src, { id: ID, blob: toRevise.blob }, { title: "Claim status", body: "Revised\n" })).ok ? await read(h, ID) : toRevise, h.env());
    expect(again.ok).toBe(true);
    h.as("sam-ortiz");
    expect((await askToLook(await read(h, ID), "dana-reyes", undefined, h.env())).ok).toBe(true);
  });

  it("asks someone whose GitHub name has an underscore, as a managed company account does", async () => {
    const h = setup();
    h.repo.access["jane_acme"] = "write";
    await seed(h, ID, { author: "erin-ng" });
    h.as("dana-reyes");
    const asked = await askToLook(await read(h, ID), "@jane_acme", undefined, h.env());
    expect(asked.ok).toBe(true);
    expect(h.repo.pulls[0]!.requested).toEqual(["jane_acme"]);
  });

  it("lets an owner who was already asked to look again be asked, while another's request still stands", async () => {
    const h = setup();
    await seed(h, "2026-12-10-two-owners", { author: "erin-ng" });
    h.as("dana-reyes");
    await requestChanges(await read(h, "2026-12-10-two-owners"), ["Be clearer"], h.env());
    h.as("sam-ortiz");
    await requestChanges(await read(h, "2026-12-10-two-owners"), ["Say when"], h.env());
    h.as("erin-ng");
    await requestReviews(h.src, h.repo.pulls[0]!.number, ["sam-ortiz"]);

    const item = await read(h, "2026-12-10-two-owners");
    expect(item.state).toBe("needs-revision");
    expect((await askToLook(item, "sam-ortiz", undefined, h.env())).ok).toBe(true);
    expect((await askToLook(item, "dana-reyes", undefined, h.env())).ok).toBe(false);
  });

  it("an error from GitHub is the caller's to turn into words", async () => {
    const h = setup();
    await submittedByErin(h);
    h.as("dana-reyes");
    const waiting = await read(h, ID);
    const down = { ...h.src, fetch: () => Promise.resolve(new Response("{}", { status: 500 })) };
    await expect(accept(waiting, { ...h.env(), src: down })).rejects.toBeInstanceOf(GitHubError);
  });
});


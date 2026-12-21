import { describe, expect, it } from "vitest";
import { readFile } from "../../../src/github/files.js";
import { fetchPullFiles, submitReview } from "../../../src/github/pulls.js";
import { PRODUCT } from "../../../src/product.js";
import { mergeProposed, proposeChange, type TeamChange } from "../../../src/team/change.js";
import { fetchTeam } from "../../../src/team/shared.js";
import { PRODUCT_OWNER, editTeamFile } from "../../../src/team/team-file.js";
import type { WorldRepo } from "../../support/github-world.js";
import { TEAM_YML, setup } from "./harness.js";

const AT = new Date("2026-01-02T03:04:05Z");
const BRANCH = `${PRODUCT.command}/team-20260102-030405`;

function twoOwners() {
  const edited = editTeamFile(TEAM_YML, { kind: "roles", github: "sam-ortiz", roles: [PRODUCT_OWNER] });
  if (!edited.ok) throw new Error(edited.why);
  return edited.text;
}

async function start(o: { approvals?: number; yml?: string } = {}) {
  const harness = setup("dana-reyes");
  const repo = harness.world.addRepo("Acme/team", {
    files: { "team/team.yml": o.yml ?? twoOwners() },
    access: { "dana-reyes": "write", "sam-ortiz": "write" },
    approvals: o.approvals ?? 0,
  });
  const src = harness.src("Acme/team");
  const now = await fetchTeam(src);
  const edited = editTeamFile(o.yml ?? twoOwners(), { kind: "add", member: { name: "Erin Ng", github: "erin-ng", roles: [] } });
  if (!edited.ok) throw new Error(edited.why);
  if (now.file.kind !== "ok") throw new Error("no team file");
  const change: TeamChange = { path: "team/team.yml", text: edited.text, sha: now.file.sha, title: "Add Erin Ng", what: "Adds Erin Ng to the team." };
  return { ...harness, repo, src, now, change };
}

describe("proposeChange", () => {
  it("branches from main, commits the one file, opens a pull request and asks the other product owners", async () => {
    const { repo, src, now, change } = await start();
    const mainBefore = repo.head("main");
    const result = await proposeChange(src, now, change, AT);
    expect(result).toMatchObject({ ok: true, number: 1, url: "https://github.com/Acme/team/pull/1", branch: BRANCH });
    if (!result.ok) return;
    expect(result.head).toBe(repo.head(BRANCH));
    expect(repo.head("main")).toBe(mainBefore);
    expect(repo.file("team/team.yml", BRANCH)).toBe(change.text);
    expect(repo.commitCount(BRANCH)).toBe(repo.commitCount("main") + 1);
    expect(repo.pulls[0]).toMatchObject({ title: "Add Erin Ng", head: BRANCH, base: "main", author: "dana-reyes", requested: ["sam-ortiz"] });
  });

  it("removes a file the same way, which is gone from main once it is merged", async () => {
    const { repo, src, now } = await start();
    const path = "team/instructions/plan.md";
    repo.write(path, "Plan.\n");
    const sha = (await readFile(src, path, "main"))!.sha;
    const result = await proposeChange(src, now, { path, remove: true, sha, title: "Remove the plan instructions", what: "Removes them." }, AT);
    if (!result.ok) throw new Error(result.text);
    expect(result.head).toBe(repo.head(BRANCH));
    expect(repo.file(path, BRANCH)).toBeUndefined();
    expect(repo.file(path)).toBe("Plan.\n");
    expect(repo.pulls[0]).toMatchObject({ title: "Remove the plan instructions", requested: ["sam-ortiz"] });
    expect(await fetchPullFiles(src, result.number)).toEqual([path]);

    repo.updateBranch(BRANCH);
    expect(repo.file(path, BRANCH)).toBeUndefined();
    expect(await mergeProposed(src, { ...result, head: repo.head(BRANCH)! }, async () => {})).toEqual({ ok: true });
    expect(Object.keys(repo.files())).toEqual(["team/team.yml"]);
  });

  it.each([
    ["another text", (repo: WorldRepo) => repo.write("team/instructions/plan.md", "New plan.\n")],
    ["nothing left", () => {}],
  ])("removes nothing, and leaves no branch, when someone was first with %s", async (_what, meanwhile) => {
    const { repo, src, now } = await start();
    meanwhile(repo);
    const result = await proposeChange(src, now, { path: "team/instructions/plan.md", remove: true, sha: "1".repeat(40), title: "Remove it", what: "Removes it." }, AT);
    expect(result).toEqual({ ok: false, text: expect.stringMatching(/^Couldn't open the change: someone changed that file first/) });
    expect(repo.branches()).toEqual(["main"]);
    expect(repo.pulls).toEqual([]);
  });

  it("asks no one when the person is the only product owner", async () => {
    const { world, src, now, change } = await start({ yml: TEAM_YML });
    await proposeChange(src, now, change, AT);
    expect(world.requests.some((r) => r.path.includes("requested_reviewers"))).toBe(false);
  });

  it("says so, and leaves no branch, when someone saved the file first", async () => {
    const { repo, src, now, change } = await start();
    repo.write("team/team.yml", `${twoOwners()}# touched\n`);
    const result = await proposeChange(src, now, change, AT);
    expect(result).toEqual({ ok: false, text: expect.stringMatching(/^Couldn't open the change: someone changed that file first/) });
    expect(repo.branches()).toEqual(["main"]);
  });

  it("says so when a change was opened at the same second", async () => {
    const { src, now, change } = await start();
    await proposeChange(src, now, change, AT);
    const again = await proposeChange(src, now, { ...change, sha: undefined, path: "team/other.yml" }, AT);
    expect(again).toMatchObject({ ok: false, text: expect.stringContaining("same moment") });
  });

  it("removes its branch when GitHub fails after making it", async () => {
    const { world, repo, src, now, change } = await start();
    const failing = { ...src, fetch: (url: string, init: Parameters<typeof world.fetch>[1]) => (init.method === "POST" && url.endsWith("/pulls") ? Promise.resolve(new Response("{}", { status: 500 })) : world.fetch(url, init)) };
    await expect(proposeChange(failing, now, change, AT)).rejects.toMatchObject({ kind: "bad-response" });
    expect(repo.branches()).toEqual(["main"]);
  });
});

describe("mergeProposed", () => {
  it("merges exactly the head and deletes the branch once another owner approved", async () => {
    const { world, repo, src, now, change } = await start({ approvals: 1 });
    const opened = await proposeChange(src, now, change, AT);
    if (!opened.ok) throw new Error(opened.text);

    const alone = await mergeProposed(src, opened, async () => {});
    expect(alone).toMatchObject({ ok: false, waiting: true });
    expect(repo.file("team/team.yml")).toBe(twoOwners());

    world.login = "dana-reyes";
    expect(await submitReview(src, opened.number, { event: "APPROVE", commit: opened.head })).toMatchObject({ ok: false });
    world.login = "sam-ortiz";
    expect(await submitReview(src, opened.number, { event: "APPROVE", commit: opened.head })).toEqual({ ok: true });
    world.login = "dana-reyes";

    expect(await mergeProposed(src, opened, async () => {})).toEqual({ ok: true });
    expect(repo.file("team/team.yml")).toBe(change.text);
    expect(repo.branches()).toEqual(["main"]);
    expect(repo.pulls[0]).toMatchObject({ merged: true, state: "closed" });
  });

  it("tries a 405 three times a second apart, and no more", async () => {
    const { repo, src, now, change } = await start({ approvals: 1 });
    const opened = await proposeChange(src, now, change, AT);
    if (!opened.ok) throw new Error(opened.text);
    const sleeps: number[] = [];
    const result = await mergeProposed(src, opened, async (ms) => void sleeps.push(ms));
    expect(result).toMatchObject({ ok: false, waiting: true, text: expect.stringContaining("waiting for a review") });
    expect(sleeps).toEqual([1000, 1000]);
    expect(repo.pulls[0]!.merged).toBe(false);
  });

  it("gets past the moment just after a pull request opens", async () => {
    const { repo, src, now, change } = await start();
    const opened = await proposeChange(src, now, change, AT);
    if (!opened.ok) throw new Error(opened.text);
    repo.mergeNotReady = 2;
    const sleeps: number[] = [];
    expect(await mergeProposed(src, opened, async (ms) => void sleeps.push(ms))).toEqual({ ok: true });
    expect(sleeps).toHaveLength(2);
  });

  it("refuses a head that has moved, and does not delete the branch", async () => {
    const { repo, src, now, change } = await start();
    const opened = await proposeChange(src, now, change, AT);
    if (!opened.ok) throw new Error(opened.text);
    repo.write("team/extra.md", "sneaked in", BRANCH);
    const result = await mergeProposed(src, opened, async () => {});
    expect(result).toMatchObject({ ok: false, waiting: false, text: expect.stringContaining("moved on") });
    expect(repo.branches()).toContain(BRANCH);
    expect(repo.file("team/extra.md")).toBeUndefined();
  });

  it("never deletes a branch that is not its own", async () => {
    const { repo, src, now, change } = await start();
    const opened = await proposeChange(src, now, change, AT);
    if (!opened.ok) throw new Error(opened.text);
    repo.write("note.md", "mine", "keep-me");
    const result = await mergeProposed(src, { ...opened, branch: "keep-me" }, async () => {});
    expect(result).toEqual({ ok: true });
    expect(repo.branches()).toContain("keep-me");
  });
});

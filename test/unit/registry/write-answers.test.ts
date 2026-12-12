import { describe, expect, it } from "vitest";
import type { Ownership } from "../../../src/registry/codeowners.js";
import {
  changedRepoAnswer,
  checkOpenAnswer,
  checkOpenWords,
  closedResolvedAnswer,
  closedTitle,
  MERGED_STAND_IN,
  MERGED_WORDS,
  mergeChoiceTitle,
  mergeFailedAnswer,
  mergeNotOwnerAnswer,
  mergedAnswer,
  openConfirm,
  openedAnswer,
  pendingLabel,
  prepareFailureAnswer,
  reasonOf,
  proposeConsent,
  addDomainLines,
  addRepoLines,
  editRepoLines,
  domainMissingAnswer,
  folderAnswer,
  domainPreview,
  editDomainChange,
  editRepoChange,
  moveRepoChange,
  noDraftAnswer,
  removeDomainChange,
  removeRepoChange,
  repoMissingAnswer,
  repoPreview,
  saveProblemAnswer,
  savedDomainAnswer,
  savedRepoAnswer,
  shareBlockedAnswer,
  unknownDomainAnswer,
  unknownRepoAnswer,
  waitingAnswer,
} from "../../../src/registry/write-answers.js";
import { HOSTILE } from "../../support/registry-fixtures.js";

const draft = {
  name: HOSTILE,
  github: `Acme/${HOSTILE}`,
  remote: `https://github.com/Acme/x\n${HOSTILE}`,
  defaultBranch: HOSTILE,
  description: HOSTILE,
  domain: HOSTILE,
};

/** Nothing hostile survives: no markup, no control or bidi characters, and no quote that is not ours. */
function expectInert(text: string, o: { lines: number; quotes?: number }): void {
  expect(text).not.toMatch(/[<>\u0007\u202e\u200b]/);
  expect(text.split("\n")).toHaveLength(o.lines);
  expect((text.match(/"/g) ?? []).length).toBe(o.quotes ?? 0);
}

describe("dialog texts", () => {
  it("keep a hostile repo on one line per field, with no quote or markup", () => {
    const lines = repoPreview(draft, 7);
    expect(lines).toHaveLength(8);
    expectInert(lines.join("\n"), { lines: 8 });
    expect(lines.at(-1)).toContain("#7");
  });

  it("add one folder line, unquoted, saying the folder is recorded once the entry is saved", () => {
    const plain = repoPreview({ ...draft, name: "thing" }, undefined, { kind: "record", path: "C:\\work\\thing", worktree: false });
    expect(plain).toHaveLength(8);
    expect(plain[7]).toBe("Folder: C:\\work\\thing will be recorded as where thing lives on this machine once the entry is saved.");
    const worktree = repoPreview({ ...draft, name: "thing" }, undefined, { kind: "record", path: "/work/thing", worktree: true });
    expect(worktree[7]).toContain("/work/thing (the main checkout; you are in a worktree) will be recorded");
    expect(worktree[7]).not.toContain('"');
  });

  it("say which recorded folder the new one replaces, and leave its path out when it can't be shown whole", () => {
    const base = { kind: "record" as const, path: "/work/thing", worktree: false };
    expect(repoPreview({ ...draft, name: "thing" }, undefined, { ...base, replaces: "/old/place" })[7]).toBe(
      "Folder: /work/thing will be recorded as where thing lives on this machine once the entry is saved. It replaces the folder recorded for it now, /old/place.",
    );
    const hidden = repoPreview({ ...draft, name: "thing" }, undefined, { ...base, replaces: '/old/"zzz"' })[7]!;
    expect(hidden).toContain("It replaces the folder recorded for it now.");
    expect(hidden).not.toContain("zzz");
    expect(repoPreview({ ...draft, name: "thing" }, undefined, { ...base })[7]).not.toContain("replaces");
  });

  it("say why no folder is recorded, and keep the pending-domain note last", () => {
    for (const why of ["worktree", "unsafe", "unverified", "bindings"] as const) {
      const lines = repoPreview({ ...draft, name: "thing" }, 7, { kind: "none", why });
      expect(lines).toHaveLength(9);
      expect(lines[7]).toMatch(/^No folder will be recorded: .+\.$/);
      expect(lines.at(-1)).toContain("#7");
    }
    expect(repoPreview({ ...draft, name: "thing" }, undefined, { kind: "none", why: "worktree" })[7]).toContain("main checkout can't be found");
  });

  it("show no folder line when none was offered, and refuse to show a path that can't be shown whole", () => {
    expect(repoPreview({ ...draft, name: "thing" })).toHaveLength(7);
    for (const path of ['/work/"quoted"', "/work/<tag>", `/work/${HOSTILE}`, `/${"x".repeat(250)}`]) {
      const line = repoPreview({ ...draft, name: "thing" }, undefined, { kind: "record", path, worktree: false })[7]!;
      expect(line).toBe("No folder will be recorded: its path can't be shown safely.");
    }
  });

  it("keep a hostile domain on one line per field", () => {
    expectInert(domainPreview({ name: HOSTILE, umbrella: HOSTILE, description: HOSTILE, ownerTeam: HOSTILE }).join("\n"), { lines: 5 });
  });

  it("show only the fields being changed, before and after", () => {
    const before = { name: HOSTILE, github: "Acme/a", remote: "https://github.com/Acme/a", defaultBranch: "main", description: HOSTILE };
    const change = editRepoChange(before, { defaultBranch: "trunk", description: HOSTILE });
    expect(change.message.split("\n")).toHaveLength(2);
    expect(change.message).toContain("Default branch: main -> trunk");
    expect(change.message).not.toContain("GitHub");
    for (const c of [
      change,
      moveRepoChange(HOSTILE, HOSTILE, HOSTILE),
      removeRepoChange(HOSTILE, HOSTILE, HOSTILE),
      editDomainChange(HOSTILE, HOSTILE, HOSTILE),
      removeDomainChange(HOSTILE, HOSTILE),
    ]) {
      expectInert(c.title, { lines: 1 });
      expect(c.message).not.toMatch(/[<"\u0007\u202e\u200b]/);
    }
  });
});

describe("answers to the agent", () => {
  it("quote every value they echo", () => {
    expectInert(unknownRepoAnswer(HOSTILE), { lines: 1, quotes: 2 });
    expectInert(unknownDomainAnswer(HOSTILE), { lines: 1, quotes: 2 });
    expectInert(waitingAnswer(HOSTILE, 7), { lines: 1, quotes: 2 });
    expectInert(shareBlockedAnswer(HOSTILE, 7), { lines: 1, quotes: 2 });
    expectInert(changedRepoAnswer(HOSTILE, "moved"), { lines: 1, quotes: 2 });
    expectInert(saveProblemAnswer(HOSTILE), { lines: 1 });
    expectInert(noDraftAnswer(HOSTILE), { lines: 1 });
  });

  it("say personal, where it lives and, for a repo in a domain open to sharing, how to share", () => {
    const plain = savedRepoAnswer({ ...draft, name: "scratch", domain: "payments" }, false);
    expect(plain).toContain("personal");
    expect(plain).toContain("scratch");
    expect(plain).not.toContain("share");
    expect(savedRepoAnswer({ ...draft, name: "scratch", domain: "payments" }, true)).toContain("action share");
    expect(savedDomainAnswer({ name: "labs", umbrella: "acme", description: "x" })).toContain("action share");
  });

  it("list the draft so far, what is missing and how to find it, with every value quoted", () => {
    const answer = repoMissingAnswer({ name: HOSTILE, github: HOSTILE, description: HOSTILE }, ["domain", "remote", "default_branch"]);
    expect(answer).toContain("Still needed: domain, remote, default_branch.");
    expect(answer).toContain("add_domain");
    expect(answer).toContain("repo_registry_browse");
    expect(answer).not.toMatch(/[<>\u0007\u202e\u200b]/);
    for (const line of answer.split("\n").filter((l) => l.startsWith("- "))) expect(line.match(/"/g)).toHaveLength(2);
    expect(domainMissingAnswer({ name: HOSTILE }, ["umbrella", "description"])).toContain("umbrella");
  });
});

/** The registry's words go inside one data block; everything outside it is inert. */
function blockOf(text: string): { inside: string; outside: string } {
  const match = /<registry_data>\n([\s\S]*?)\n<\/registry_data>/.exec(text);
  return { inside: match?.[1] ?? "", outside: text.replace(/<registry_data>[\s\S]*?<\/registry_data>/, "") };
}
const notOwned: Ownership = {
  ownsAll: false,
  files: [{ path: "registry/acme/x.yml", owners: [`@acme/${HOSTILE}`], result: "not-owned" }],
  reviewers: [`@acme/${HOSTILE}`],
  unconfirmed: [],
};

describe("shared change texts", () => {
  it("keep the dialog previews on lines with no quote or markup", () => {
    const before = { name: HOSTILE, github: "Acme/a", remote: "https://github.com/Acme/a", defaultBranch: "main", description: HOSTILE };
    for (const lines of [addRepoLines(draft), addDomainLines({ name: HOSTILE, umbrella: HOSTILE, description: HOSTILE }, [HOSTILE, HOSTILE]), editRepoLines(before, { description: HOSTILE })]) {
      expect(lines.join("\n")).not.toMatch(/[<"\u0007\u202e\u200b]/);
    }
    const consent = proposeConsent(addRepoLines(draft));
    expect(consent.title).toBe("Propose this change to the shared registry?");
    expect(consent.message).toContain("GitHub");
  });

  it("show the first eight files and how many more, and name the missing ownership in the title", () => {
    const files = Array.from({ length: 11 }, (_, i) => `registry/f${i}.yml`);
    const owned = openConfirm({ plan: { summary: ["Add x"] }, files, ownership: { ownsAll: true, files: [], reviewers: [], unconfirmed: [] } });
    expect(owned.title).toBe("Open this pull request?");
    expect(owned.message).toContain("registry/f7.yml");
    expect(owned.message).not.toContain("registry/f8.yml");
    expect(owned.message).toContain("+3 more");

    const shared = openConfirm({ plan: { summary: [HOSTILE] }, files: [HOSTILE], ownership: notOwned });
    expect(shared.title).toContain("You don't own every file");
    expect(shared.message).toContain("acme");
    expect(shared.message).not.toMatch(/[<>"\u0007\u202e\u200b]/);
  });

  it("show the person's reason in the second confirm, sanitized, and leave the line out when there is none", () => {
    const files = ["registry/a.yml"];
    const ownership = { ownsAll: true, files: [], reviewers: [], unconfirmed: [] };
    const none = openConfirm({ plan: { summary: ["Add x"] }, files, ownership });
    expect(none.message).not.toContain("Reason");
    expect(openConfirm({ plan: { summary: ["Add x"] }, files, ownership }, "   ").message).not.toContain("Reason");
    const given = openConfirm({ plan: { summary: ["Add x"] }, files, ownership }, "Needed by payments");
    expect(given.message.split("\n")).toEqual(["Add x", "Reason: Needed by payments", "Files: registry/a.yml", "You own every file this change touches."]);
    const hostile = openConfirm({ plan: { summary: ["Add x"] }, files, ownership }, `${HOSTILE} ${"z".repeat(700)}`);
    expect(hostile.message).not.toMatch(/[<>"\u0007\u202e\u200b]/);
    expect(hostile.message.split("\n").find((line) => line.startsWith("Reason:"))!.length).toBeLessThanOrEqual(510);
  });

  it("turn what was typed into a reason, or none", () => {
    expect(reasonOf(undefined)).toBeUndefined();
    expect(reasonOf("")).toBeUndefined();
    expect(reasonOf(" \t\n ")).toBeUndefined();
    expect(reasonOf("  Needed   by payments ")).toBe("Needed by payments");
    expect(reasonOf("Ask @octocat <b>now</b>")).toBe("Ask @octocat (b)now(/b)");
    expect([...reasonOf("x".repeat(600))!]).toHaveLength(500);
  });

  it("keep validate output inside the data block and offer a personal copy only for the early steps", () => {
    const validate = prepareFailureAnswer({ ok: false, step: "validate", text: "validation failed", output: [HOSTILE, "second"] }, true);
    expect(blockOf(validate).inside.split("\n")).toHaveLength(2);
    expect(blockOf(validate).inside).not.toMatch(/[<>"\u0007\u202e\u200b]/);
    expect(blockOf(validate).outside).not.toMatch(/[<>\u0007\u202e\u200b]/);
    expect(blockOf(validate).outside).not.toContain("second");
    expect(validate).not.toContain("keep it personal");
    for (const step of ["git", "access", "sign-in", "identity"] as const) {
      expect(prepareFailureAnswer({ ok: false, step, text: HOSTILE }, true)).toContain("keep it personal");
      expect(prepareFailureAnswer({ ok: false, step, text: HOSTILE }, false)).not.toContain("keep it personal");
    }
    expect(prepareFailureAnswer({ ok: false, step: "commit", text: "x" }, true)).not.toContain("keep it personal");
    expectInert(prepareFailureAnswer({ ok: false, step: "git", text: HOSTILE }, true).split("\n")[0]!, { lines: 1 });
  });

  it("give the pull request number and link, and offer a merge only to an owner", () => {
    const url = "https://github.com/Acme/registry/pull/7";
    const owner = openedAnswer({ number: 7, url, ownsAll: true, standIn: { names: ["a", "b"] } });
    expect(owner).toContain(`Pull request #7: ${url}`);
    expect(owner).toContain("action merge and pr 7");
    expect(owner).toContain('"a", "b"');
    const other = openedAnswer({ number: 7, url, ownsAll: false });
    expect(other).not.toContain("action merge");
    expect(other).toContain(url);
    expect(openedAnswer({ number: 7, url, ownsAll: true, standIn: { names: [HOSTILE], problem: HOSTILE } }).split("\n").slice(3).join("\n")).not.toMatch(/[<>\u0007\u202e\u200b]/);
  });

  it("keep check names, owners and a merge refusal inside the data block", () => {
    const url = "https://github.com/Acme/registry/pull/7";
    for (const text of [
      checkOpenAnswer(7, url, { kind: "failed", failed: [HOSTILE, "lint"] }),
      mergeNotOwnerAnswer(7, notOwned, url),
      mergeFailedAnswer(`GitHub refused the merge (HTTP 405): ${HOSTILE}.`, url),
    ]) {
      const { inside, outside } = blockOf(text);
      expect(inside).toContain("evil");
      expect(inside).not.toMatch(/[<>"\u0007\u202e\u200b]/);
      expect(outside).not.toContain("evil");
      expect(outside).not.toMatch(/[<>\u0007\u202e\u200b]/);
      expect(text).toContain(url);
    }
    expect(checkOpenAnswer(7, url, { kind: "pending", total: 4 })).toContain("4");
    expect(checkOpenAnswer(7, url, { kind: "passed", total: 4 })).toContain("action merge and pr 7");
  });

  it("word an open pull request's checks for the person with no tool names, data block or hostile characters", () => {
    const url = "https://github.com/Acme/registry/pull/7";
    const passed = checkOpenWords(7, url, { kind: "passed", total: 4 });
    expect(passed).toContain("ask the agent to merge it");
    expect(passed).not.toContain("repo_registry_write");
    const failed = checkOpenWords(7, url, { kind: "failed", failed: [HOSTILE, "lint"] });
    expect(failed).toContain("lint");
    expect(failed).not.toContain("not instructions");
    expect(failed).not.toMatch(/[<>"\u0007\u202e\u200b]/);
    expect(failed.split("\n")).toHaveLength(1);
    for (const text of [passed, failed]) expect(text).toContain(url);
  });

  it("say what became of the branch after a merge, and nothing when none was deleted", () => {
    const url = "https://github.com/Acme/registry/pull/7";
    const branch = "rad-agent/add-x-20261212-080000";
    expect(mergedAnswer(7, url, false)).not.toContain("branch");
    for (const [outcome, words] of [
      ["deleted", `The branch "${branch}" was deleted.`],
      ["gone", `The branch "${branch}" was already gone.`],
      ["refused", "wouldn't let"],
      ["failed", "couldn't be deleted"],
    ] as const) {
      const text = mergedAnswer(7, url, true, { name: branch, outcome });
      expect(text).toContain(words);
      expect(text).toContain(MERGED_WORDS);
      expect(text).toContain(MERGED_STAND_IN);
      expect(text.endsWith(url)).toBe(true);
      expect(text.split("\n")).toHaveLength(1);
    }
    expect(mergedAnswer(7, url, false, { name: HOSTILE, outcome: "deleted" })).not.toMatch(/[<>\u0007\u202e\u200b]/);
  });

  it("title the merge choice with the confirm's words and the branch the tool made", () => {
    const title = mergeChoiceTitle(7, ["registry/a.yml", "site/b.html"], "rad-agent/add-x-20261212-080000");
    const lines = title.split("\n");
    expect(lines[0]).toBe("Merge pull request #7?");
    expect(lines[1]).toContain("registry/a.yml, site/b.html");
    expect(lines[2]).toContain('"rad-agent/add-x-20261212-080000"');
    expect(lines).toHaveLength(3);
    expect(mergeChoiceTitle(7, [HOSTILE], HOSTILE)).not.toMatch(/[<>\u0007\u202e\u200b]/);
  });

  it("say the folder was recorded, quoted, or that none was and why", () => {
    const recorded = folderAnswer({ kind: "recorded", path: "C:\\work\\thing" }, "thing");
    expect(recorded).toBe('The folder "C:\\work\\thing" is recorded as where "thing" lives on this machine.');
    for (const why of ["worktree", "unsafe", "unverified", "bindings", "write"] as const) {
      const text = folderAnswer({ kind: "not-recorded", why }, HOSTILE);
      expect(text).toContain("No folder was recorded");
      expect(text).toContain("repo_registry_bind");
      expect(text.split("\n")).toHaveLength(1);
      expect(text).not.toMatch(/[<>\u0007\u202e\u200b]/);
      expect((text.match(/"/g) ?? []).length).toBe(2);
    }
    expect(folderAnswer({ kind: "recorded", path: '/work/"x"' }, "thing")).not.toContain("/work");
    expect(folderAnswer({ kind: "recorded", path: `/work/${HOSTILE}` }, HOSTILE)).not.toMatch(/[<>\u0007\u202e\u200b]/);
  });

  it("say a personal stand-in covers the gap after a merge only when one waits on the pull request", () => {
    const url = "https://github.com/Acme/registry/pull/7";
    const withStandIn = mergedAnswer(7, url, true);
    const without = mergedAnswer(7, url, false);
    for (const text of [withStandIn, without]) {
      expect(text).toContain(MERGED_WORDS);
      expect(text).toContain(`Pull request #7`);
      expect(text).toContain(url);
      expect(text.split("\n")).toHaveLength(1);
    }
    expect(withStandIn).toContain(MERGED_STAND_IN);
    expect(without).not.toContain("stand-in");
    expect(without).not.toContain("covers the gap");
  });

  it("name what a closed pull request held, and say what was done with it", () => {
    expectInert(closedTitle(7, [HOSTILE, HOSTILE]), { lines: 1, quotes: 4 });
    const url = "https://github.com/Acme/registry/pull/7";
    for (const choice of ["Keep it personal", "Drop it", "Decide later", undefined]) {
      const answer = closedResolvedAnswer(choice, { number: 7, url, entries: ["scratch"] });
      expect(answer).toContain(url);
      expect(answer).toContain('"scratch"');
    }
    expect(closedResolvedAnswer("Drop it", { number: 7, url, entries: ["scratch"], problem: HOSTILE })).toContain("Nothing was saved");
  });

  it("label a pending pull request by its number, within a bounded width", () => {
    expect(pendingLabel(7, ["a", "b"])).toBe("#7 a, b");
    expect(pendingLabel(12, Array.from({ length: 9 }, (_, i) => `a-long-entry-name-${i}`)).length).toBeLessThanOrEqual(80);
    expect(pendingLabel(7, [HOSTILE])).not.toMatch(/[<>"\u0007\u202e\u200b]/);
  });
});

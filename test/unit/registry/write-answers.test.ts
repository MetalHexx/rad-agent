import { describe, expect, it } from "vitest";
import {
  changedRepoAnswer,
  domainMissingAnswer,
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

  it("say personal, where it lives and, only when a port exists, how to share", () => {
    const plain = savedRepoAnswer({ ...draft, name: "scratch", domain: "payments" }, false);
    expect(plain).toContain("personal");
    expect(plain).toContain("scratch");
    expect(plain).not.toContain("share");
    expect(savedRepoAnswer({ ...draft, name: "scratch", domain: "payments" }, true)).toContain("action share");
    expect(savedDomainAnswer({ name: "labs", umbrella: "acme", description: "x" }, true)).toContain("action share");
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

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asFolderWrites, draftFromFolder } from "../../../src/registry/draft.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { impactRegistry, makeGitRepo, makeWorktree, toRegistry } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-draft-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const index = indexRegistry(toRegistry(impactRegistry));
const draftOf = (remotes: Record<string, string>) => {
  const folder = makeGitRepo(join(temp, "repo"), remotes);
  return draftFromFolder(folder, index);
};

describe("draftFromFolder", () => {
  it("drafts github, remote, branch and slug from an scp-like origin", () => {
    expect(draftOf({ origin: "git@github.com:Acme/Widget.git" })).toEqual({
      ok: true,
      facts: { github: "Acme/Widget", remote: "git@github.com:Acme/Widget.git", defaultBranch: "main", name: "widget" },
    });
  });

  it("falls back to owner-name when the repo's name is taken", () => {
    const drafted = draftOf({ origin: "https://github.com/Acme/Ledger" });
    expect(drafted).toMatchObject({ ok: true, facts: { github: "Acme/Ledger", name: "acme-ledger" } });
  });

  it("reads the forms of a github.com remote", () => {
    const forms: Record<string, [string, string]> = {
      "https with .git": ["https://github.com/Me/x.git", "https://github.com/Me/x.git"],
      "http": ["http://github.com/Me/x", "https://github.com/Me/x"],
      "ssh url": ["ssh://git@github.com/Me/x.git", "https://github.com/Me/x"],
      "ssh url with a port": ["ssh://git@GitHub.com:22/Me/x", "https://github.com/Me/x"],
      "https with userinfo": ["https://user:token@github.com/Me/x", "https://github.com/Me/x"],
      "scp without a user": ["github.com:Me/x", "https://github.com/Me/x"],
    };
    for (const [label, [url, remote]] of Object.entries(forms)) {
      rmSync(join(temp, "repo"), { recursive: true, force: true });
      expect(draftOf({ origin: url }), label).toMatchObject({ ok: true, facts: { github: "Me/x", remote } });
    }
  });

  it("prefers origin, then the first remote on github.com, and skips other hosts", () => {
    expect(draftOf({ fork: "git@github.com:Me/fork.git", origin: "https://github.com/Me/main" })).toMatchObject({ facts: { github: "Me/main" } });
    rmSync(join(temp, "repo"), { recursive: true, force: true });
    expect(draftOf({ origin: "https://gitlab.com/Me/x", upstream: "https://github.com/Up/x", other: "https://github.com/O/x" })).toMatchObject({
      facts: { github: "Up/x" },
    });
  });

  it("refuses a repo with no GitHub remote, with none, and a folder outside git", () => {
    expect(draftOf({ origin: "https://gitlab.com/Me/x" })).toEqual({ ok: false, problem: "that repo has no GitHub remote, so it can't be registered" });
    rmSync(join(temp, "repo"), { recursive: true, force: true });
    expect(draftOf({})).toMatchObject({ ok: false, problem: expect.stringContaining("no GitHub remote") });
    mkdirSync(join(temp, "plain"));
    expect(draftFromFolder(join(temp, "plain"), index)).toEqual({ ok: false, problem: "that folder isn't in a git repo" });
  });

  it("takes the default branch from the remote's HEAD first, then HEAD, and leaves it out when detached", () => {
    const folder = makeGitRepo(join(temp, "repo"), { origin: "https://github.com/Me/x" });
    const gitDir = join(folder, ".git");
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feature\n");
    expect(draftFromFolder(folder, index)).toMatchObject({ facts: { defaultBranch: "feature" } });

    mkdirSync(join(gitDir, "refs", "remotes", "origin"), { recursive: true });
    writeFileSync(join(gitDir, "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/trunk\n");
    expect(draftFromFolder(folder, index)).toMatchObject({ facts: { defaultBranch: "trunk" } });

    rmSync(join(gitDir, "refs"), { recursive: true });
    writeFileSync(join(gitDir, "HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
    const detached = draftFromFolder(folder, index);
    expect(detached.ok && "defaultBranch" in detached.facts).toBe(false);
  });

  it("ignores a branch with invisible characters", () => {
    const folder = makeGitRepo(join(temp, "repo"), { origin: "https://github.com/Me/x" });
    writeFileSync(join(folder, ".git", "HEAD"), "ref: refs/heads/main\u202e\n");
    const drafted = draftFromFolder(folder, index);
    expect(drafted.ok && "defaultBranch" in drafted.facts).toBe(false);
  });

  it("reads the remotes from the main repository for a worktree", () => {
    const main = makeGitRepo(join(temp, "main"), { origin: "https://github.com/Me/x" });
    const worktree = makeWorktree(main, join(temp, "wt"));
    expect(draftFromFolder(worktree, index)).toMatchObject({ ok: true, facts: { github: "Me/x", defaultBranch: "feature" } });
  });
});

describe("asFolderWrites", () => {
  it("returns the folder's casing for the same value in another case", () => {
    expect(asFolderWrites("meorg/cased-thing", "MeOrg/Cased-Thing")).toBe("MeOrg/Cased-Thing");
    expect(asFolderWrites("MEORG/CASED-THING", "MeOrg/Cased-Thing")).toBe("MeOrg/Cased-Thing");
    expect(asFolderWrites("MeOrg/Cased-Thing", "MeOrg/Cased-Thing")).toBe("MeOrg/Cased-Thing");
  });

  it("returns anything else as given, so another repo or a missing folder is untouched", () => {
    expect(asFolderWrites("other/Widget", "MeOrg/Cased-Thing")).toBe("other/Widget");
    expect(asFolderWrites("meorg/cased-thing-2", "MeOrg/Cased-Thing")).toBe("meorg/cased-thing-2");
    expect(asFolderWrites("meorg/cased-thing", undefined)).toBe("meorg/cased-thing");
    expect(asFolderWrites(undefined, "MeOrg/Cased-Thing")).toBeUndefined();
    expect(asFolderWrites(undefined, undefined)).toBeUndefined();
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGitLocation } from "../../../src/registry/location.js";
import { makeGitRepo, makeSubmodule, makeWorktree } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-location-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

describe("findGitLocation", () => {
  it("reads a repository's root, git directory and remotes in order", () => {
    const root = makeGitRepo(join(temp, "repo"), { origin: "https://github.com/a/b.git", upstream: "git@github.com:c/d.git" });
    const location = findGitLocation(root);
    expect(location).toMatchObject({ root, gitDir: join(root, ".git"), commonDir: join(root, ".git"), worktree: false, mainCheckout: root });
    expect(location?.remotes).toEqual([
      { name: "origin", url: "https://github.com/a/b.git" },
      { name: "upstream", url: "git@github.com:c/d.git" },
    ]);
  });

  it("finds the repository from a subfolder", () => {
    const root = makeGitRepo(join(temp, "repo"), { origin: "https://github.com/a/b" });
    const deep = join(root, "src", "deep");
    mkdirSync(deep, { recursive: true });
    expect(findGitLocation(deep)?.root).toBe(root);
  });

  it("recognizes a worktree and names its main checkout and shared remotes", () => {
    const main = makeGitRepo(join(temp, "main"), { origin: "https://github.com/a/b" });
    const worktree = makeWorktree(main, join(temp, "wt"));
    const location = findGitLocation(worktree);
    expect(location).toMatchObject({ root: worktree, worktree: true, mainCheckout: main, commonDir: join(main, ".git") });
    expect(location?.gitDir).toBe(join(main, ".git", "worktrees", "wt"));
    expect(location?.remotes).toEqual([{ name: "origin", url: "https://github.com/a/b" }]);
  });

  it("recognizes a submodule by its own gitdir and config, which has no commondir", () => {
    const parent = makeGitRepo(join(temp, "super"), { origin: "https://github.com/a/super" });
    const sub = makeSubmodule(parent, "lib", { origin: "https://github.com/a/lib" });
    const location = findGitLocation(join(sub));
    expect(location).toMatchObject({ root: sub, worktree: false, gitDir: join(parent, ".git", "modules", "lib") });
    expect(location?.mainCheckout).toBeUndefined();
    expect(location?.remotes).toEqual([{ name: "origin", url: "https://github.com/a/lib" }]);
  });

  it("parses config case-insensitively, with quotes, comments and every url", () => {
    const root = makeGitRepo(join(temp, "repo"), {});
    writeFileSync(
      join(root, ".git", "config"),
      [
        '[Remote "origin"]',
        '\tURL = "https://github.com/a/b.git" ; the main one',
        "\turl = git@github.com:a/b.git # mirror",
        "\tpushurl = git@github.com:a/pushonly.git",
        '[remote "other"]',
        "\turl = https://example.com/x/y",
        '[url "https://github.com/"]',
        "\tinsteadOf = gh:",
        '[include]',
        "\tpath = ../other-config",
        '[branch "main"]',
        "\turl = https://example.com/not/a-remote",
        "",
      ].join("\r\n"),
    );
    expect(findGitLocation(root)?.remotes).toEqual([
      { name: "origin", url: "https://github.com/a/b.git" },
      { name: "origin", url: "git@github.com:a/b.git" },
      { name: "other", url: "https://example.com/x/y" },
    ]);
  });

  it("returns no location outside a repository, and no remotes when the config is unreadable", () => {
    const loose = join(temp, "loose");
    mkdirSync(loose);
    expect(findGitLocation(join(loose, "nonexistent", "x"))).toBeUndefined();
    const root = makeGitRepo(join(temp, "repo"), {});
    rmSync(join(root, ".git", "config"));
    expect(findGitLocation(root)?.remotes).toEqual([]);
  });

  it("gives up on a .git file that points nowhere", () => {
    const folder = join(temp, "broken");
    mkdirSync(folder);
    writeFileSync(join(folder, ".git"), "not a pointer\n");
    expect(findGitLocation(folder)).toBeUndefined();
  });
});

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloneRepo, defaultCloneParent, planFolderBinding, verifyBindingPath, verifyFolder, writeBinding } from "../../../src/registry/bind.js";
import { readBindings, type BindingsFile } from "../../../src/registry/bindings.js";
import { findGitLocation } from "../../../src/registry/location.js";
import { neutralCwd, type RunCommand, type RunOptions, type RunResult } from "../../../src/registry/run.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { makeGitRepo, makeWorktree, smallRegistries, toRegistry } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-bind-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const index = indexRegistry(toRegistry(smallRegistries.uses));

describe("verifyBindingPath", () => {
  it("accepts a folder holding the repo, ignoring remote case, and stores the repo root", () => {
    const folder = makeGitRepo(join(temp, "pay"), { origin: "git@github.com:ACME/Pay-Api.git" });
    mkdirSync(join(folder, "src"));
    expect(verifyBindingPath(index, "pay-api", join(folder, "src"))).toEqual({ ok: true, root: folder });
    expect(verifyBindingPath(index, "pay-api", folder)).toEqual({ ok: true, root: folder });
  });

  it("refuses a missing folder, a non-repo and a different repo with fixed words", () => {
    const other = makeGitRepo(join(temp, "other"), { origin: "https://github.com/evil/secret-name" });
    const plain = join(temp, "plain");
    mkdirSync(plain);
    const refusals = [join(temp, "gone"), plain, other].map((path) => verifyBindingPath(index, "pay-api", path));
    expect(refusals).toEqual([
      { ok: false, problem: "that folder doesn't exist" },
      { ok: false, problem: "that folder isn't a git repo" },
      { ok: false, problem: "that folder holds a different repo" },
    ]);
  });

  it("refuses a worktree and names the main checkout", () => {
    const main = makeGitRepo(join(temp, "main"), { origin: "https://github.com/acme/pay-api" });
    const worktree = makeWorktree(main, join(temp, "wt", "feature"));
    expect(verifyBindingPath(index, "pay-api", worktree)).toEqual({ ok: false, problem: "that folder is a worktree", mainCheckout: main });
  });
});

describe("verifyFolder", () => {
  it("checks a folder against a GitHub identity with no registry, ignoring case", () => {
    const folder = makeGitRepo(join(temp, "thing"), { origin: "https://github.com/MeOrg/Thing" });
    expect(verifyFolder("meorg/thing", folder)).toEqual({ ok: true, root: folder });
    expect(verifyFolder("MEORG/THING", folder)).toEqual({ ok: true, root: folder });
    expect(verifyFolder("meorg/other", folder)).toEqual({ ok: false, problem: "that folder holds a different repo" });
    expect(verifyFolder("meorg/thing", join(temp, "gone"))).toEqual({ ok: false, problem: "that folder doesn't exist" });
  });
});

describe("planFolderBinding", () => {
  it("records the repo's root for a folder, or a folder inside it", () => {
    const folder = makeGitRepo(join(temp, "thing"), { origin: "https://github.com/MeOrg/Thing" });
    mkdirSync(join(folder, "src"));
    expect(planFolderBinding("MeOrg/Thing", folder)).toEqual({ kind: "record", path: folder, worktree: false });
    expect(planFolderBinding("meorg/thing", join(folder, "src"))).toEqual({ kind: "record", path: folder, worktree: false });
  });

  it("records the main checkout for a worktree, and says it was one", () => {
    const main = makeGitRepo(join(temp, "main"), { origin: "https://github.com/MeOrg/Thing" });
    const worktree = makeWorktree(main, join(temp, "wt", "feature"));
    expect(planFolderBinding("MeOrg/Thing", worktree)).toEqual({ kind: "record", path: main, worktree: true });
  });

  it("records nothing for a worktree whose main checkout is not a .git folder's parent", () => {
    const bare = join(temp, "bare.git");
    const gitDir = join(bare, "worktrees", "wt");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(bare, "config"), '[remote "origin"]\n\turl = https://github.com/MeOrg/Thing\n');
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feature\n");
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    const worktree = join(temp, "wt");
    mkdirSync(worktree);
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    expect(findGitLocation(worktree)).toMatchObject({ worktree: true });
    expect(findGitLocation(worktree)?.mainCheckout).toBeUndefined();
    expect(planFolderBinding("MeOrg/Thing", worktree)).toEqual({ kind: "none", why: "worktree" });
  });

  describe("with the bindings file", () => {
    const file = () => join(temp, "state", "registry.local.json");
    const repo = () => makeGitRepo(join(temp, "thing"), { origin: "https://github.com/MeOrg/Thing" });
    const bindings = (name: string) => ({ name, file: file() });

    it("is the same plan when there is no file or nothing recorded under the name", () => {
      const folder = repo();
      expect(planFolderBinding("MeOrg/Thing", folder, bindings("thing"))).toEqual({ kind: "record", path: folder, worktree: false });
      writeBinding(file(), "other", join(temp, "other"), new Date());
      expect(planFolderBinding("MeOrg/Thing", folder, bindings("thing"))).toEqual({ kind: "record", path: folder, worktree: false });
    });

    it("records nothing when the file can't be read, and leaves it as it is", () => {
      mkdirSync(join(temp, "state"));
      writeFileSync(file(), "{ my notes");
      expect(planFolderBinding("MeOrg/Thing", repo(), bindings("thing"))).toEqual({ kind: "none", why: "bindings" });
      expect(readFileSync(file(), "utf8")).toBe("{ my notes");
    });

    it("names the folder already recorded under the name, whatever its case, and only when it is another folder", () => {
      const folder = repo();
      writeBinding(file(), "Thing", join(temp, "old-place"), new Date());
      expect(planFolderBinding("MeOrg/Thing", folder, bindings("thing"))).toEqual({ kind: "record", path: folder, worktree: false, replaces: join(temp, "old-place") });
      writeBinding(file(), "thing", folder, new Date());
      expect(planFolderBinding("MeOrg/Thing", folder, bindings("thing"))).toEqual({ kind: "record", path: folder, worktree: false });
    });
  });

  it("records nothing for another repo, a folder outside git, or a path that can't be shown whole", () => {
    const folder = makeGitRepo(join(temp, "thing"), { origin: "https://github.com/MeOrg/Thing" });
    expect(planFolderBinding("other/thing", folder)).toEqual({ kind: "none", why: "unverified" });
    mkdirSync(join(temp, "plain"));
    expect(planFolderBinding("MeOrg/Thing", join(temp, "plain"))).toEqual({ kind: "none", why: "unverified" });
    expect(planFolderBinding("MeOrg/Thing", join(temp, "gone"))).toEqual({ kind: "none", why: "unverified" });
    // Sized from the temp folder, so the path is 215 characters wherever it runs (over the 200 a path may be shown at, under Windows' 260), and over 200 anyway when the temp folder is already long.
    const long = makeGitRepo(join(temp, "x".repeat(Math.max(1, 215 - (temp.length + 1)))), { origin: "https://github.com/MeOrg/Thing" });
    expect(long.length).toBeGreaterThan(200);
    expect(planFolderBinding("MeOrg/Thing", long)).toEqual({ kind: "none", why: "unsafe" });
  });
});

describe("writeBinding", () => {
  const now = new Date("2026-12-08T10:00:00Z");

  it("creates the file, then replaces an existing entry and keeps the others", () => {
    const file = join(temp, "state", "bindings.json");
    expect(writeBinding(file, "pay-api", "/work/pay-api", now)).toBeUndefined();
    expect(writeBinding(file, "ledger", "/work/ledger", now)).toBeUndefined();
    expect(writeBinding(file, "pay-api", "/elsewhere/pay-api", new Date("2026-12-09T10:00:00Z"))).toBeUndefined();
    expect(readBindings(file)).toEqual({
      ok: true,
      file: {
        bindings: {
          "pay-api": { path: "/elsewhere/pay-api", boundAt: "2026-12-09T10:00:00.000Z" },
          ledger: { path: "/work/ledger", boundAt: "2026-12-08T10:00:00.000Z" },
        },
      },
    });
    expect(readdirSync(dirname(file))).toEqual(["bindings.json"]);
  });

  it("replaces an entry whose name differs only in case, leaving one", () => {
    const file = join(temp, "bindings.json");
    expect(writeBinding(file, "rad-agent", "/old", now)).toBeUndefined();
    expect(writeBinding(file, "Rad-Agent", "/new", now)).toBeUndefined();
    const read = readBindings(file);
    expect(read.ok && Object.keys(read.file.bindings)).toEqual(["Rad-Agent"]);
  });

  it("leaves an unparseable file untouched and returns a problem", () => {
    const file = join(temp, "bindings.json");
    writeFileSync(file, "{ my own notes");
    expect(writeBinding(file, "pay-api", "/work/pay-api", now)).toEqual(expect.any(String));
    expect(readFileSync(file, "utf8")).toBe("{ my own notes");
  });
});

describe("defaultCloneParent", () => {
  const bound = (...entries: Array<[string, string]>): BindingsFile => ({
    bindings: Object.fromEntries(entries.map(([path, boundAt], i) => [`r${i}`, { path, boundAt }])),
  });

  it("prefers the most common parent among bindings", () => {
    const bindings = bound(["/a/one", "2026-01-01T00:00:00Z"], ["/b/two", "2026-02-01T00:00:00Z"], ["/b/three", "2026-01-02T00:00:00Z"]);
    expect(defaultCloneParent(bindings, undefined, "/cwd")).toBe("/b");
  });

  it("breaks a tie with the most recent binding", () => {
    const bindings = bound(["/a/one", "2026-01-01T00:00:00Z"], ["/b/two", "2026-03-01T00:00:00Z"]);
    expect(defaultCloneParent(bindings, undefined, "/cwd")).toBe("/b");
  });

  it("falls back to the parent of the repo we stand in, using a worktree's main checkout", () => {
    const main = makeGitRepo(join(temp, "code", "main"), { origin: "https://github.com/acme/pay-api" });
    const plain = findGitLocation(main);
    expect(defaultCloneParent({ bindings: {} }, plain, "/cwd")).toBe(join(temp, "code"));
    const worktree = findGitLocation(makeWorktree(main, join(temp, "trees", "feature")));
    expect(defaultCloneParent({ bindings: {} }, worktree, "/cwd")).toBe(join(temp, "code"));
  });

  it("uses cwd as the last resort", () => {
    expect(defaultCloneParent({ bindings: {} }, undefined, "/cwd")).toBe("/cwd");
  });
});

describe("cloneRepo", () => {
  interface Call {
    file: string;
    args: string[];
    opts: RunOptions;
  }
  const fake = (results: { config?: Partial<RunResult>; clone?: Partial<RunResult> } = {}): { run: RunCommand; calls: Call[] } => {
    const calls: Call[] = [];
    const run: RunCommand = async (file, args, opts) => {
      calls.push({ file, args, opts });
      const base: RunResult = { code: 0, stdout: "", stderr: "" };
      return { ...base, ...(args[0] === "config" ? { code: 1, ...results.config } : results.clone) };
    };
    return { run, calls };
  };
  const remote = "https://github.com/Acme/pay-api";
  const clone = (calls: Call[]): Call => calls.find((call) => call.args[0] === "clone")!;

  it("clones from a neutral folder with prompts off and BatchMode ssh", async () => {
    const { run, calls } = fake();
    const target = join(temp, "pay-api");
    expect(await cloneRepo({ remote, target, env: { PATH: "x", GIT_ASKPASS: "ask" }, run })).toEqual({ ok: true });
    const call = clone(calls);
    expect(call.file).toBe("git");
    expect(call.args).toEqual(["clone", "--", remote, target]);
    expect(call.opts.cwd).toBe(neutralCwd());
    expect(call.opts.timeoutMs).toBe(10 * 60 * 1000);
    expect(call.opts.env).toMatchObject({
      PATH: "x",
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      GIT_ASKPASS: "",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
    });
    const config = calls.find((c) => c.args[0] === "config")!;
    expect(config.args).toEqual(["config", "--global", "--get", "core.sshCommand"]);
    expect(config.opts.cwd).toBe(neutralCwd());
  });

  it("leaves the person's own ssh choice alone", async () => {
    const own = { GIT_SSH_COMMAND: "ssh -i mykey" };
    const viaEnv = fake();
    await cloneRepo({ remote, target: join(temp, "a"), env: own, run: viaEnv.run });
    expect(clone(viaEnv.calls).opts.env?.GIT_SSH_COMMAND).toBe("ssh -i mykey");

    const viaGitSsh = fake();
    await cloneRepo({ remote, target: join(temp, "b"), env: { GIT_SSH: "plink" }, run: viaGitSsh.run });
    expect(clone(viaGitSsh.calls).opts.env).not.toHaveProperty("GIT_SSH_COMMAND");

    const viaConfig = fake({ config: { code: 0, stdout: "ssh -i other\n" } });
    await cloneRepo({ remote, target: join(temp, "c"), env: {}, run: viaConfig.run });
    expect(clone(viaConfig.calls).opts.env).not.toHaveProperty("GIT_SSH_COMMAND");
    expect(clone(viaConfig.calls).opts.env?.GIT_ASKPASS).toBe("");
  });

  it("refuses a bad remote and a non-empty target without running git", async () => {
    const { run, calls } = fake();
    const full = join(temp, "full");
    mkdirSync(full);
    writeFileSync(join(full, "file"), "x");
    expect(await cloneRepo({ remote: "https://evil.example/a/b", target: join(temp, "t"), env: {}, run })).toMatchObject({ ok: false });
    expect(await cloneRepo({ remote: "--upload-pack=x", target: join(temp, "t"), env: {}, run })).toMatchObject({ ok: false });
    expect(await cloneRepo({ remote, target: full, env: {}, run })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("never lets a GIT_DIR or config injection reach git, and refuses a relative target", async () => {
    const { run, calls } = fake();
    const env = { PATH: "x", GIT_DIR: "/evil/.git", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.sshCommand", GIT_CONFIG_VALUE_0: "evil" };
    expect(await cloneRepo({ remote, target: join(temp, "ok"), env, run })).toEqual({ ok: true });
    for (const call of calls) {
      expect(Object.keys(call.opts.env ?? {}).filter((name) => /^GIT_(DIR|CONFIG)/.test(name))).toEqual([]);
    }
    const before = calls.length;
    expect(await cloneRepo({ remote, target: "relative/dir", env: {}, run })).toMatchObject({ ok: false });
    expect(calls).toHaveLength(before);
  });

  it("accepts an existing empty target and the ssh remote form", async () => {
    const { run } = fake();
    const empty = join(temp, "empty");
    mkdirSync(empty);
    expect(await cloneRepo({ remote: "git@github.com:Acme/pay-api.git", target: empty, env: {}, run })).toEqual({ ok: true });
  });

  it("maps each failure to a plain problem", async () => {
    const problem = async (clone: Partial<RunResult>): Promise<string> => {
      const result = await cloneRepo({ remote, target: join(temp, "t"), env: {}, run: fake({ clone }).run });
      return result.ok ? "" : result.problem;
    };
    expect(await problem({ code: null, missing: true })).toMatch(/isn't installed/);
    expect(await problem({ code: null })).toMatch(/timed out/);
    expect(await problem({ code: 128, stderr: "git@github.com: Permission denied (publickey).\n" })).toMatch(/sign in to GitHub without a prompt/);
    expect(await problem({ code: 128, stderr: "Host key verification failed.\n" })).toMatch(/sign in to GitHub without a prompt/);
    expect(await problem({ code: 128, stderr: "Cloning into 'x'...\nfatal: repository 'y' not found\n\n" })).toBe("fatal: repository 'y' not found");
    expect((await problem({ code: 1, stderr: `fatal: ${"x".repeat(500)} <b>` })).length).toBeLessThanOrEqual(160);
  });
});

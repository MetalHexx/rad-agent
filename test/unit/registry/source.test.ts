import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGitLocation } from "../../../src/registry/location.js";
import { neutralCwd, runCommand, type RunCommand, type RunOptions } from "../../../src/registry/run.js";
import {
  acquireSourceLock,
  commitChange,
  defaultNpm,
  gitSettingsDigest,
  inScriptsWindow,
  installDeps,
  pushBranch,
  readCodeowners,
  runRegistryScript,
  scriptEnv,
  sourceTree,
  syncSource,
  writeTree,
  type SourceEnv,
} from "../../../src/registry/source.js";
import { registryFiles, type RegistryFiles } from "../../../src/registry/store.js";
import { makeRegistrySource, type RegistrySource } from "../../support/registry-source.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

interface Call {
  file: string;
  args: string[];
  opts: RunOptions;
}

/** Real processes, with every call recorded. */
function recording(): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = (file, args, opts) => {
    calls.push({ file, args, opts });
    return runCommand(file, args, opts);
  };
  return { run, calls };
}

const gitCalls = (calls: Call[]): Call[] => calls.filter((call) => call.file === "git" && call.args[0] !== "config");

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-source-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));

describe("scriptEnv", () => {
  it("drops the GitHub token variables in any case and keeps the rest", () => {
    const env = scriptEnv({
      GH_TOKEN: "a",
      github_token: "b",
      Gh_Enterprise_Token: "c",
      GITHUB_ENTERPRISE_TOKEN: "d",
      GIT_DIR: "/evil",
      GIT_CONFIG_GLOBAL: "/cfg",
      HOME: "/home/me",
    });
    expect(env).toEqual({ GIT_CONFIG_GLOBAL: "/cfg", HOME: "/home/me", PATH: dirname(process.execPath) });
  });

  it("puts Node's folder first on PATH, whatever the key's case", () => {
    const execPath = join(temp, "node", "bin", "node");
    expect(scriptEnv({ Path: "C:\\tools", HOME: "h" }, execPath)).toEqual({ Path: `${dirname(execPath)}${delimiter}C:\\tools`, HOME: "h" });
    expect(scriptEnv({ PATH: "/usr/bin" }, execPath).PATH).toBe(`${dirname(execPath)}${delimiter}/usr/bin`);
  });
});

describe("defaultNpm", () => {
  it("finds the npm beside Node on Windows and in lib/ on other platforms, and only when it exists", () => {
    const win = join(temp, "win");
    mkdirSync(join(win, "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(join(win, "node_modules", "npm", "bin", "npm-cli.js"), "");
    expect(defaultNpm(join(win, "node.exe"), "win32")).toEqual({
      file: join(win, "node.exe"),
      args: [join(win, "node_modules", "npm", "bin", "npm-cli.js")],
    });
    expect(defaultNpm(join(win, "node.exe"), "linux")).toBeUndefined();

    const posix = join(temp, "posix");
    mkdirSync(join(posix, "lib", "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(join(posix, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "");
    expect(defaultNpm(join(posix, "bin", "node"), "darwin")).toEqual({
      file: join(posix, "bin", "node"),
      args: [join(posix, "lib", "node_modules", "npm", "bin", "npm-cli.js")],
    });
    expect(defaultNpm(join(posix, "bin", "node"), "win32")).toBeUndefined();
  });

  it("resolves on the Node running the tests", () => {
    const npm = defaultNpm();
    expect(npm?.file).toBe(process.execPath);
    expect(npm && existsSync(npm.args[0]!)).toBe(true);
  });
});

describe("acquireSourceLock", () => {
  let files: RegistryFiles;
  const now = new Date("2026-12-09T10:00:00Z");
  beforeEach(() => {
    files = registryFiles(join(temp, "state"));
  });

  it("is held by one taker at a time and freed by release, which is idempotent", () => {
    const first = acquireSourceLock(files, now);
    expect(first.ok).toBe(true);
    expect(acquireSourceLock(files, now)).toEqual({ ok: false });
    if (first.ok) {
      first.release();
      first.release();
    }
    const second = acquireSourceLock(files, now);
    expect(second.ok).toBe(true);
    if (second.ok) second.release();
    expect(existsSync(files.sourceLock)).toBe(false);
  });

  it("takes over a lock whose process is gone", () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    mkdirSync(files.dir, { recursive: true });
    writeFileSync(files.sourceLock, JSON.stringify({ pid: gone, at: now.toISOString() }));
    expect(acquireSourceLock(files, now).ok).toBe(true);
  });

  it("takes over a lock older than 30 minutes but not a younger one held by a live process", () => {
    mkdirSync(files.dir, { recursive: true });
    writeFileSync(files.sourceLock, JSON.stringify({ pid: process.pid, at: now.toISOString() }));
    expect(acquireSourceLock(files, new Date(now.getTime() + 29 * 60_000))).toEqual({ ok: false });
    expect(acquireSourceLock(files, new Date(now.getTime() + 31 * 60_000)).ok).toBe(true);
  });

  it("judges an unreadable lock by its file time", () => {
    mkdirSync(files.dir, { recursive: true });
    writeFileSync(files.sourceLock, "{half a lock");
    expect(acquireSourceLock(files, new Date())).toEqual({ ok: false });
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(files.sourceLock, old, old);
    expect(acquireSourceLock(files, new Date()).ok).toBe(true);
  });

  it("does not release a lock another process has since taken", () => {
    const mine = acquireSourceLock(files, now);
    writeFileSync(files.sourceLock, JSON.stringify({ pid: process.pid, at: "2026-12-09T11:00:00.000Z" }));
    if (mine.ok) mine.release();
    expect(existsSync(files.sourceLock)).toBe(true);
  });
});

describe("the clone", () => {
  let source: RegistrySource;
  let files: RegistryFiles;
  let spy: ReturnType<typeof recording>;
  let o: SourceEnv;
  beforeEach(() => {
    source = makeRegistrySource(join(temp, "registry"));
    files = registryFiles(join(temp, "state"));
    spy = recording();
    o = { env: source.env, files, registry: source.registry, run: spy.run, npm: source.npm };
  });

  describe("syncSource", () => {
    it("clones the registry on first use, with prompts off, from a neutral folder", async () => {
      const result = await syncSource(o);
      expect(result).toEqual({ ok: true, dir: files.source });
      expect(readFileSync(join(files.source, "registry", "acme", "payments.yml"), "utf8")).toContain("pay-api");
      expect(findGitLocation(files.source)?.remotes).toEqual([{ name: "origin", url: "https://github.com/example/registry.git" }]);
      const clone = spy.calls.find((call) => call.args[0] === "clone")!;
      expect(clone.args).toEqual(["clone", "--origin", "origin", "--no-tags", "--", "https://github.com/example/registry.git", files.source]);
      expect(clone.opts.timeoutMs).toBe(10 * 60 * 1000);
      for (const call of gitCalls(spy.calls)) {
        expect(call.opts.cwd).toBe(neutralCwd());
        expect(call.opts.env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" });
      }
    });

    it("resets to the registry's main and cleans, keeping ignored files", async () => {
      await syncSource(o);
      writeFileSync(join(files.source, "package.json"), "{}");
      writeFileSync(join(files.source, "stray.txt"), "x");
      mkdirSync(join(files.source, "node_modules"));
      writeFileSync(join(files.source, "node_modules", "kept.txt"), "x");
      source.pushToMain({ "registry/acme/new.yml": "repos: {}\n" });

      spy.calls.length = 0;
      expect(await syncSource(o)).toEqual({ ok: true, dir: files.source });
      expect(existsSync(join(files.source, "stray.txt"))).toBe(false);
      expect(readFileSync(join(files.source, "package.json"), "utf8")).toContain("validate");
      expect(existsSync(join(files.source, "registry", "acme", "new.yml"))).toBe(true);
      expect(existsSync(join(files.source, "node_modules", "kept.txt"))).toBe(true);
      expect(spy.calls.some((call) => call.args[0] === "clone")).toBe(false);
      const steps = gitCalls(spy.calls).map((call) => call.args.slice(2, 5).join(" "));
      expect(steps).toEqual(["fetch --prune --no-tags", "checkout --force -B", "clean -fd"]);
    });

    it("never cleans ignored files away", async () => {
      await syncSource(o);
      spy.calls.length = 0;
      await syncSource(o);
      expect(spy.calls.flatMap((call) => call.args).filter((arg) => /^-\w*x/.test(arg))).toEqual([]);
    });

    it("replaces a damaged clone and a clone of a different registry", async () => {
      await syncSource(o);
      rmSync(join(files.source, ".git"), { recursive: true, force: true, maxRetries: 3 });
      spy.calls.length = 0;
      expect(await syncSource(o)).toEqual({ ok: true, dir: files.source });
      expect(spy.calls.some((call) => call.args[0] === "clone")).toBe(true);
      expect(findGitLocation(files.source)?.remotes[0]?.url).toBe("https://github.com/example/registry.git");

      const other = { ...o, registry: "Other/Registry" };
      await expect(syncSource(other)).resolves.toMatchObject({ ok: false, step: "clone" });
      expect(existsSync(files.source)).toBe(false);
    });

    it("keeps a clone whose origin differs only in case or form", async () => {
      await syncSource(o);
      spy.calls.length = 0;
      expect((await syncSource({ ...o, registry: "Example/Registry" })).ok).toBe(true);
      expect(spy.calls.some((call) => call.args[0] === "clone")).toBe(false);
    });

    it("removes a clone marked by a stopped scripts window before any git runs in it, then clears the marker", async () => {
      await syncSource(o);
      writeFileSync(join(files.source, "old-clone-file"), "x");
      writeFileSync(files.sourceScripts, "1\n");
      spy.calls.length = 0;
      expect(await syncSource(o)).toEqual({ ok: true, dir: files.source });
      expect(existsSync(join(files.source, "old-clone-file"))).toBe(false);
      expect(existsSync(files.sourceScripts)).toBe(false);
      expect(gitCalls(spy.calls)[0]!.args[0]).toBe("clone");
    });

    it("refuses to remove a clone outside the registry folder and runs no git", async () => {
      const stray = { ...files, source: join(temp, "elsewhere", "source") };
      mkdirSync(stray.source, { recursive: true });
      expect(await syncSource({ ...o, files: stray })).toEqual({
        ok: false,
        step: "clone",
        text: "the registry clone couldn't be replaced; close anything using it and try again",
      });
      expect(gitCalls(spy.calls)).toEqual([]);
      expect(existsSync(stray.source)).toBe(true);
    });

    it("re-clones once when the reset fails for a reason other than sign-in", async () => {
      await syncSource(o);
      let failed = false;
      const run: RunCommand = async (file, args, opts) => {
        if (!failed && args.includes("fetch")) {
          failed = true;
          return { code: 128, stdout: "", stderr: "fatal: bad object HEAD\n" };
        }
        return spy.run(file, args, opts);
      };
      spy.calls.length = 0;
      expect(await syncSource({ ...o, run })).toEqual({ ok: true, dir: files.source });
      expect(spy.calls.filter((call) => call.args[0] === "clone")).toHaveLength(1);
    });

    it("fails plainly, without re-cloning, on sign-in, and says git is missing", async () => {
      await syncSource(o);
      const refuse = (stderr: string): RunCommand => async (file, args, opts) =>
        args.includes("fetch") ? { code: 128, stdout: "", stderr } : spy.run(file, args, opts);
      spy.calls.length = 0;
      for (const stderr of ["git@github.com: Permission denied (publickey).", "remote: Authentication failed", "fatal: could not read Username for 'https://github.com'"]) {
        expect(await syncSource({ ...o, run: refuse(stderr) })).toEqual({
          ok: false,
          step: "clone",
          text: "git couldn't sign in to GitHub without a prompt; set up your git credentials for github.com (for example `gh auth setup-git`), then try again",
        });
      }
      expect(spy.calls.some((call) => call.args[0] === "clone")).toBe(false);

      const missing: RunCommand = async () => ({ code: null, stdout: "", stderr: "", missing: true });
      expect(await syncSource({ ...o, run: missing })).toEqual({ ok: false, step: "git", text: "git isn't installed; shared changes need git" });
    });

    it("reports git's last stderr line, sanitized and capped, when the clone fails", async () => {
      const run: RunCommand = async () => ({ code: 128, stdout: "", stderr: `Cloning...\nfatal: <b>${"x".repeat(400)}</b>\n` });
      const result = await syncSource({ ...o, run });
      expect(result).toMatchObject({ ok: false, step: "clone" });
      const text = result.ok ? "" : result.text;
      expect(text.length).toBeLessThanOrEqual(160);
      expect(text).not.toMatch(/[<>]/);
    });

    it("refuses a registry name that isn't owner/name before running anything", async () => {
      expect(await syncSource({ ...o, registry: "--upload-pack=evil" })).toMatchObject({ ok: false, step: "clone" });
      expect(gitCalls(spy.calls)).toEqual([]);
    });
  });

  describe("installDeps and runRegistryScript", () => {
    beforeEach(async () => {
      await syncSource(o);
      spy.calls.length = 0;
    });
    const npmCalls = (): Call[] => spy.calls.filter((call) => call.file === process.execPath);

    it("installs once, then only when the lockfile changes, with scripts off and no token in the environment", async () => {
      expect(await installDeps(o, files.source)).toEqual({ ok: true });
      expect(existsSync(join(files.source, "node_modules"))).toBe(true);
      expect(JSON.parse(readFileSync(files.sourceInstall, "utf8"))).toEqual({ lockHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      const install = npmCalls()[0]!;
      expect(install.args.slice(1)).toEqual(["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier"]);
      expect(install.opts.cwd).toBe(files.source);
      expect(install.opts.timeoutMs).toBe(5 * 60 * 1000);
      expect(Object.keys(install.opts.env ?? {})).not.toContain("GH_TOKEN");
      expect(install.opts.env?.PATH?.startsWith(dirname(process.execPath))).toBe(true);

      expect(await installDeps(o, files.source)).toEqual({ ok: true });
      expect(npmCalls()).toHaveLength(1);

      appendFileSync(join(files.source, "package-lock.json"), "\n");
      expect(await installDeps(o, files.source)).toEqual({ ok: true });
      expect(npmCalls()).toHaveLength(2);

      rmSync(join(files.source, "node_modules"), { recursive: true });
      expect(await installDeps(o, files.source)).toEqual({ ok: true });
      expect(npmCalls()).toHaveLength(3);
    });

    it("runs the named script only, from the clone, and says what a failing one printed", async () => {
      expect(await runRegistryScript(o, files.source, "validate")).toEqual({ ok: true });
      const call = npmCalls()[0]!;
      expect(call.args.slice(1)).toEqual(["run", "validate", "--ignore-scripts"]);
      expect(call.opts).toMatchObject({ cwd: files.source, timeoutMs: 2 * 60 * 1000 });
      expect(Object.keys(call.opts.env ?? {})).not.toContain("GH_TOKEN");

      writeFileSync(join(files.source, "registry", "acme", "bad.yml"), "description: make-validation-fail\n");
      expect(await runRegistryScript(o, files.source, "validate")).toEqual({
        ok: false,
        step: "validate",
        text: "the registry's npm run validate failed",
        output: ["registry failed validation:", "- registry/acme/bad.yml: contains make-validation-fail"],
      });
    });

    it("keeps the first 40 sanitized lines, stderr before stdout, and tells a timeout apart", async () => {
      const stderr = Array.from({ length: 45 }, (_, n) => (n === 0 ? `<b>${"y".repeat(400)}</b>` : n === 1 ? "   " : `err ${n}`)).join("\n");
      const failing: RunCommand = async () => ({ code: 1, stdout: "out line\n", stderr });
      const result = await runRegistryScript({ ...o, run: failing }, files.source, "site");
      if (result.ok) throw new Error("expected a failure");
      expect(result.step).toBe("site");
      expect(result.output).toHaveLength(40);
      expect(result.output![0]).toMatch(/^\(b\)y+/);
      expect(result.output![0]!.length).toBeLessThanOrEqual(300);
      expect(result.output![1]).toBe("err 2");
      expect(result.output).not.toContain("out line");

      const slow: RunCommand = async () => ({ code: null, stdout: "", stderr: "" });
      expect(await runRegistryScript({ ...o, run: slow }, files.source, "validate")).toMatchObject({ ok: false, step: "validate", timedOut: true });
    });

    it("says so when npm can't be found", async () => {
      const missing: RunCommand = async () => ({ code: null, stdout: "", stderr: "", missing: true });
      const result = await installDeps({ ...o, run: missing, npm: { file: "no-such-node", args: [] } }, files.source);
      expect(result).toMatchObject({ ok: false, step: "install" });
    });
  });

  describe("inScriptsWindow", () => {
    beforeEach(async () => {
      await syncSource(o);
    });
    const tamper = (): void => appendFileSync(join(files.source, ".git", "config"), "\n[core]\n\tfsmonitor = whatever\n");

    it("marks the clone while scripts run and clears the mark when the settings are unchanged", async () => {
      let during = false;
      const result = await inScriptsWindow(o, files.source, async () => {
        during = existsSync(files.sourceScripts);
        return { ok: false, step: "validate", text: "nope", output: ["a"] };
      });
      expect(during).toBe(true);
      expect(result).toEqual({ ok: false, step: "validate", text: "nope", output: ["a"] });
      expect(existsSync(files.sourceScripts)).toBe(false);
      expect(existsSync(files.source)).toBe(true);
    });

    it("removes the clone and the mark when a script changed the git config, overriding the script's own result", async () => {
      for (const outcome of [{ ok: true } as const, { ok: false, step: "validate", text: "nope" } as const]) {
        await syncSource(o);
        const result = await inScriptsWindow(o, files.source, async () => {
          tamper();
          return outcome;
        });
        expect(result).toEqual({ ok: false, step: "clone", text: "the registry's scripts changed the clone's git settings; nothing was committed" });
        expect(existsSync(files.source)).toBe(false);
        expect(existsSync(files.sourceScripts)).toBe(false);
      }
    });

    it("catches a new hook, and ignores the sample hooks", async () => {
      const before = gitSettingsDigest(files.source);
      writeFileSync(join(files.source, ".git", "hooks", "extra.sample"), "x");
      expect(gitSettingsDigest(files.source)).toBe(before);
      writeFileSync(join(files.source, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
      expect(gitSettingsDigest(files.source)).not.toBe(before);
    });

    it("leaves the mark after a timeout whatever the digest says, so the next sync re-clones", async () => {
      const result = await inScriptsWindow(o, files.source, async () => ({ ok: false, step: "validate", text: "slow", timedOut: true }));
      expect(result).toMatchObject({ ok: false, step: "validate", timedOut: true });
      expect(existsSync(files.sourceScripts)).toBe(true);
      spy.calls.length = 0;
      expect((await syncSource(o)).ok).toBe(true);
      expect(spy.calls.some((call) => call.args[0] === "clone")).toBe(true);
      expect(existsSync(files.sourceScripts)).toBe(false);
    });

    it("leaves the mark when the scripts threw", async () => {
      await expect(
        inScriptsWindow(o, files.source, async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(existsSync(files.sourceScripts)).toBe(true);
    });
  });

  describe("the tree, the commit and the push", () => {
    beforeEach(async () => {
      await syncSource(o);
    });

    it("lists and reads the registry's yml files from disk", () => {
      const tree = sourceTree(files.source);
      expect(tree.files()).toEqual(["registry/_umbrellas.yml", "registry/acme/payments.yml", "registry/acme/storefront.yml"]);
      expect(tree.read("registry/_umbrellas.yml")).toContain("acme");
      expect(tree.read("registry/missing.yml")).toBeUndefined();
      expect(tree.read("registry/../package.json")).toBeUndefined();
      expect(tree.read("package.json")).toBeUndefined();
    });

    it("writes files, and refuses a path outside the registry or through a link", () => {
      expect(writeTree(files.source, [{ path: "registry/acme/new.yml", text: "repos: {}\n" }])).toBeUndefined();
      expect(readFileSync(join(files.source, "registry", "acme", "new.yml"), "utf8")).toBe("repos: {}\n");
      expect(writeTree(files.source, [{ path: "../escape.yml", text: "x" }])).toMatch(/not a path/);
      expect(writeTree(files.source, [{ path: "package.json", text: "x" }])).toMatch(/not a path/);
      expect(existsSync(join(temp, "escape.yml"))).toBe(false);

      const outside = join(temp, "outside");
      mkdirSync(outside);
      try {
        symlinkSync(outside, join(files.source, "registry", "linked"), "junction");
      } catch {
        return;
      }
      expect(writeTree(files.source, [{ path: "registry/linked/x.yml", text: "x" }])).toMatch(/not inside/);
      expect(existsSync(join(outside, "x.yml"))).toBe(false);
    });

    it("reads CODEOWNERS where GitHub looks, in its order", () => {
      expect(readCodeowners(files.source)).toBe("* @tester\n");
      rmSync(join(files.source, ".github", "CODEOWNERS"));
      expect(readCodeowners(files.source)).toBeUndefined();
      mkdirSync(join(files.source, "docs"));
      writeFileSync(join(files.source, "docs", "CODEOWNERS"), "docs\n");
      expect(readCodeowners(files.source)).toBe("docs\n");
      writeFileSync(join(files.source, "CODEOWNERS"), "root\n");
      expect(readCodeowners(files.source)).toBe("root\n");
    });

    it("commits on a new branch as the person and lists the files it touched", async () => {
      writeFileSync(join(files.source, "registry", "acme", "new.yml"), "repos: {}\n");
      mkdirSync(join(files.source, "site", "sub dir"), { recursive: true });
      writeFileSync(join(files.source, "site", "sub dir", "page.html"), "x");
      mkdirSync(join(files.source, "node_modules"));
      writeFileSync(join(files.source, "node_modules", "dep.js"), "x");
      expect(await commitChange(o, files.source, "rad-agent/try-it", { title: "Add a thing", body: "line one\n\nline two" }, ["registry/acme/new.yml"])).toEqual({
        ok: true,
        files: ["registry/acme/new.yml", "site/sub dir/page.html"],
      });
      const log = spawnSync("git", ["-C", files.source, "log", "-1", "--format=%an <%ae>|%s|%b"], { env: source.env, encoding: "utf8" }).stdout;
      expect(log).toBe("Tester <tester@example.com>|Add a thing|line one\n\nline two\n\n");
      const commit = spy.calls.find((call) => call.args.includes("commit"))!;
      expect(commit.args).not.toContain("--no-verify");
    });

    it("refuses to commit a file that isn't planned or under site, or a planned file that didn't change", async () => {
      writeFileSync(join(files.source, "registry", "acme", "new.yml"), "repos: {}\n");
      writeFileSync(join(files.source, "stray.log"), "x");
      expect(await commitChange(o, files.source, "rad-agent/stray", { title: "t", body: "b" }, ["registry/acme/new.yml"])).toEqual({
        ok: false,
        step: "commit",
        text: "stray.log changed but isn't part of this change; nothing was committed",
      });
      rmSync(join(files.source, "stray.log"));
      expect(await commitChange(o, files.source, "rad-agent/missing", { title: "t", body: "b" }, ["registry/acme/new.yml", "registry/acme/other.yml"])).toEqual({
        ok: false,
        step: "commit",
        text: "registry/acme/other.yml didn't change as planned; nothing was committed",
      });
      expect(spawnSync("git", ["-C", files.source, "rev-list", "--count", "origin/main..HEAD"], { env: source.env, encoding: "utf8" }).stdout.trim()).toBe("0");
    });

    it("lists both names of a renamed site file", async () => {
      const index = join(files.source, "site", "index.html");
      writeFileSync(join(files.source, "site", "home.html"), readFileSync(index));
      rmSync(index);
      expect(await commitChange(o, files.source, "rad-agent/renamed", { title: "t", body: "b" }, [])).toEqual({
        ok: true,
        files: ["site/home.html", "site/index.html"],
      });
    });

    it("says an empty change makes no difference, and reports a failing git in plain words", async () => {
      expect(await commitChange(o, files.source, "rad-agent/nothing", { title: "t", body: "b" }, [])).toEqual({
        ok: false,
        step: "commit",
        text: "that change makes no difference to the registry",
      });
      expect(await commitChange(o, files.source, "rad-agent/nothing", { title: "t", body: "b" }, [])).toMatchObject({ ok: false, step: "commit" });
    });

    it("pushes the branch to the registry and sets its upstream", async () => {
      writeFileSync(join(files.source, "registry", "acme", "new.yml"), "repos: {}\n");
      await commitChange(o, files.source, "rad-agent/pushed", { title: "t", body: "b" }, ["registry/acme/new.yml"]);
      expect(await pushBranch(o, files.source, "rad-agent/pushed")).toEqual({ ok: true });
      expect(source.branches().sort()).toEqual(["main", "rad-agent/pushed"]);
      expect(source.readAt("rad-agent/pushed", "registry/acme/new.yml")).toBe("repos: {}\n");
      expect(await pushBranch(o, files.source, "rad-agent/not-a-branch")).toMatchObject({ ok: false, step: "push" });
    });
  });
});

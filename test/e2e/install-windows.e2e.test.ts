import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildLayout, currentTarget } from "../../src/layout.js";
import { runCommand, type RunResult } from "../support/rad-agent-process.js";
import { startReleaseServer, type ReleaseServer } from "../support/release-server.js";
import { synthesizePreviousRelease } from "../support/synthesize-release.js";
import {
  STUB_ARGS,
  assetForHost,
  createFakeReleases,
  createInstallSandbox,
  launchShim,
  readManifest,
  releaseDirFromEnv,
  stageRelease,
  withWrongDigest,
  type InstallSandbox,
  type ReleaseManifest,
} from "./helpers.js";

const releaseDir = releaseDirFromEnv();
const skipReason =
  process.platform !== "win32"
    ? "needs Windows"
    : !releaseDir
      ? "set RAD_AGENT_RELEASE_DIR to packager output for this machine"
      : undefined;

const allowUserPath = process.env.RAD_AGENT_E2E_ALLOW_USER_PATH === "1";
const allowNetwork = process.env.RAD_AGENT_TEST_NETWORK === "1";
const WINDOWS_POWERSHELL = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const hasPwsh = process.platform === "win32" && spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const hasGit = process.platform === "win32" && spawnSync("where.exe", ["git.exe"]).status === 0;

const WINGET_POINTER = "winget install --id Git.Git";
const USER_ENV_KEY = "HKCU\\Environment";

/** The raw (unexpanded) user PATH, or undefined when the value does not exist. */
function readUserPath(): string | undefined {
  const result = spawnSync("reg.exe", ["query", USER_ENV_KEY, "/v", "Path"], { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  const match = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s*(.*)$/m.exec(result.stdout);
  return match ? match[1]!.replace(/\r$/, "") : "";
}

function restoreUserPath(raw: string | undefined): void {
  if (raw === undefined) spawnSync("reg.exe", ["delete", USER_ENV_KEY, "/v", "Path", "/f"]);
  else spawnSync("reg.exe", ["add", USER_ENV_KEY, "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", raw, "/f"]);
}

/** Every path under `dir` with its size and mtime. The build holds hundreds of megabytes, so contents are not hashed. */
async function tree(dir: string): Promise<string[]> {
  const names = (await readdir(dir, { recursive: true })).sort();
  return Promise.all(
    names.map(async (name) => {
      const info = await stat(join(dir, name));
      return `${name}|${info.isDirectory() ? "dir" : info.size}|${info.mtimeMs}`;
    }),
  );
}

describe.skipIf(skipReason !== undefined)(`windows installer${skipReason ? ` (skipped: ${skipReason})` : ""}`, () => {
  let manifest: ReleaseManifest;
  let archive: string;
  let staged: Awaited<ReturnType<typeof stageRelease>>;
  let server: ReleaseServer;
  let sandbox: InstallSandbox;
  let userPathBefore: string | undefined;

  beforeAll(async () => {
    manifest = await readManifest(releaseDir!);
    archive = assetForHost(manifest);
    staged = await stageRelease(releaseDir!);
    server = await startReleaseServer({ releases: [{ version: manifest.version, dir: staged.dir }], latest: manifest.version });
    if (allowUserPath) userPathBefore = readUserPath();
  });

  afterAll(async () => {
    if (allowUserPath) restoreUserPath(userPathBefore);
    await server?.close();
    await staged?.dispose();
  });

  beforeEach(async () => {
    sandbox = await createInstallSandbox();
  });

  afterEach(async () => {
    for (const file of [archive, "SHA256SUMS"]) server.setFault(file, null);
    server.setBody("SHA256SUMS", null);
    await sandbox.disposeAll();
  });

  const shim = (): string => buildLayout.launcher(sandbox.installDir, "win32");
  const stateSettings = (): string => join(sandbox.stateDir, "agent", "settings.json");

  /**
   * The real one-liner from the README, pointed at the local release server. With `flags` it uses the
   * script-block form instead, since `irm | iex` cannot take parameters. The trailing `exit` turns the
   * installer's `$LASTEXITCODE` into the process exit code.
   */
  function install(
    options: { flags?: string[]; env?: NodeJS.ProcessEnv; host?: string; from?: ReleaseServer } = {},
  ): Promise<RunResult & { out: string }> {
    const from = options.from ?? server;
    const url = `${from.baseUrl}/latest/download/install.ps1`;
    const flags = options.flags ?? [];
    const body = flags.length === 0 ? `irm ${url} | iex` : `& ([scriptblock]::Create((irm ${url}))) ${flags.join(" ")}`;
    const host = options.host ?? WINDOWS_POWERSHELL;
    const env = sandbox.installEnv(from.baseUrl, {
      RAD_AGENT_NO_START: "1",
      // Only the one test that checks the user PATH may change it, so the others cannot disturb what it compares.
      RAD_AGENT_NO_MODIFY_PATH: "1",
      // Windows PowerShell 5.1 inherits PSModulePath from whatever started the tests. Under pwsh, GitHub's default
      // Windows shell, that lists PowerShell 7's modules first, and 5.1 then cannot load its own built-in cmdlets
      // such as Get-FileHash. Without the variable it computes its own default, so the run does not depend on the
      // launching shell.
      ...(host === WINDOWS_POWERSHELL ? { PSModulePath: undefined } : {}),
      ...options.env,
    });
    return runCommand(
      [host, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `${body}; exit $LASTEXITCODE`],
      [],
      env,
      sandbox.cwd,
    ).then((result) => ({ ...result, out: `${result.stdout}\n${result.stderr}` }));
  }

  const installOk = async (options: Parameters<typeof install>[0] = {}): Promise<void> => {
    const result = await install(options);
    expect(result.code, result.out).toBe(0);
  };

  async function layout(): Promise<{ versions: string[]; current: string }> {
    return {
      versions: (await readdir(join(sandbox.installDir, "versions"))).sort(),
      current: await readFile(join(sandbox.installDir, "current"), "utf8"),
    };
  }

  /** An environment with no Git for Windows anywhere Rad Agent looks. `System32` stays on PATH. */
  async function gitlessEnv(installGit: "no" | "yes"): Promise<NodeJS.ProcessEnv> {
    const empty = await mkdtemp(join(sandbox.root, "no-git-"));
    const pathKey = Object.keys(sandbox.env).find((key) => key.toUpperCase() === "PATH")!;
    const kept = sandbox.env[pathKey]!.split(";").filter((dir) => dir && !existsSync(join(dir.replace(/^"(.*)"$/, "$1"), "git.exe")));
    return { ProgramFiles: empty, "ProgramFiles(x86)": empty, ProgramW6432: empty, [pathKey]: kept.join(";"), RAD_AGENT_INSTALL_GIT: installGit };
  }

  it("installs a fresh machine, writes a BOM-free current file and a CRLF shim", async () => {
    await installOk();

    expect(existsSync(join(sandbox.installDir, "versions", manifest.version, "build.json"))).toBe(true);
    expect(await layout()).toEqual({ versions: [manifest.version], current: `${manifest.version}\n` });
    const current = await readFile(join(sandbox.installDir, "current"));
    expect(current[0]).not.toBe(0xef);
    const shimText = await readFile(shim(), "utf8");
    expect(shimText.split("\n").slice(0, -1).every((line) => line.endsWith("\r"))).toBe(true);
    expect(await readdir(join(sandbox.installDir, "versions"))).toEqual([manifest.version]);
  });

  // These fake the CPU through the environment, which only works from an x64 machine: on an Arm machine Windows sets
  // PROCESSOR_ARCHITEW6432 to ARM64 for the installer's process whatever the test passes in (the windows-arm64 runner
  // reported arm64 for every value). The release served here holds only this machine's archive, so a run that reports
  // another CPU stops once it has said which one it found (at the checksum list or at the download, depending on the
  // release), and installs nothing.
  const fakesCpu = process.arch === "x64";

  it.skipIf(!fakesCpu)("reads the CPU from PROCESSOR_ARCHITECTURE, not from a .NET call that some sessions answer with nothing", async () => {
    const result = await install({ env: { PROCESSOR_ARCHITECTURE: "ARM64", PROCESSOR_ARCHITEW6432: undefined } });

    expect(result.out).toContain("Detected windows-arm64.");
    expect(result.out).toContain("Nothing was installed.");
    expect(result.code).not.toBe(0);
    expect(existsSync(join(sandbox.installDir, "versions"))).toBe(false);
  });

  it.skipIf(!fakesCpu)("prefers PROCESSOR_ARCHITEW6432, which an emulated shell on an Arm machine sets to the real CPU", async () => {
    const result = await install({ env: { PROCESSOR_ARCHITECTURE: "AMD64", PROCESSOR_ARCHITEW6432: "ARM64" } });

    expect(result.out).toContain("Detected windows-arm64.");
    expect(result.code).not.toBe(0);
  });

  it.skipIf(!fakesCpu)("stops with a plain message on a CPU it has no build for", async () => {
    const result = await install({ env: { PROCESSOR_ARCHITECTURE: "x86", PROCESSOR_ARCHITEW6432: undefined } });

    expect(result.out).toContain("Unsupported CPU architecture: x86");
    expect(result.code).not.toBe(0);
    expect(existsSync(join(sandbox.installDir, "versions"))).toBe(false);
  });

  it.skipIf(!hasPwsh)("installs the same way under pwsh", async () => {
    await installOk({ host: "pwsh" });

    expect(await layout()).toEqual({ versions: [manifest.version], current: `${manifest.version}\n` });
    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(launched.stdout).toContain("stub reply: hello");
  });

  it("launches through the shim without mangling % or ^, keeping state in the sandbox ~/.rad", async () => {
    await installOk();

    const hello = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(hello.code, hello.stderr).toBe(0);
    expect(hello.stdout).toContain("stub reply: hello");
    expect(existsSync(join(sandbox.stateDir, "agent", "sessions"))).toBe(true);
    expect(existsSync(join(sandbox.home, ".pi"))).toBe(false);

    const special = await launchShim(shim(), ["-p", "50% ^up", ...STUB_ARGS], sandbox);
    expect(special.code, special.stderr).toBe(0);
    expect(special.stdout).toContain("stub reply: 50% ^up");
  });

  it("re-runs cleanly: same layout, state untouched", async () => {
    await installOk();
    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(launched.code, launched.stderr).toBe(0);
    const before = { layout: await layout(), state: await sandbox.snapshot(sandbox.stateDir) };

    await installOk();

    expect(await layout()).toEqual(before.layout);
    expect(await sandbox.snapshot(sandbox.stateDir)).toBe(before.state);
  });

  it("rejects a version that does not exist and changes nothing", async () => {
    await installOk();
    const before = await tree(sandbox.installDir);

    const result = await install({ env: { RAD_AGENT_VERSION: "9.9.9" } });

    expect(result.code).not.toBe(0);
    expect(result.out).toContain("9.9.9");
    expect(await tree(sandbox.installDir)).toEqual(before);
  });

  it("refuses a SHA256SUMS that does not match the archive and leaves the previous install intact", async () => {
    await installOk();
    const before = await tree(sandbox.installDir);
    server.setBody("SHA256SUMS", withWrongDigest(await readFile(join(staged.dir, "SHA256SUMS"), "utf8"), archive));

    const result = await install({ flags: ["-Force"] });

    expect(result.code).not.toBe(0);
    expect(result.out).toContain(archive);
    expect(await tree(sandbox.installDir)).toEqual(before);
    const launched = await launchShim(shim(), ["-p", "still here", ...STUB_ARGS], sandbox);
    expect(launched.stdout).toContain("stub reply: still here");
  });

  it("refuses a corrupted archive and leaves the previous install intact", async () => {
    await installOk();
    const before = await tree(sandbox.installDir);
    server.setFault(archive, "corrupt");

    const result = await install({ flags: ["-Force"] });

    expect(result.code).not.toBe(0);
    expect(result.out).toContain(archive);
    expect(await tree(sandbox.installDir)).toEqual(before);
  });

  it("restores a damaged version with -Force without touching ~/.rad", async () => {
    await installOk();
    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(launched.code, launched.stderr).toBe(0);
    const state = await sandbox.snapshot(sandbox.stateDir);
    const damaged = join(sandbox.installDir, "versions", manifest.version, "app", "dist", "cli.js");
    await rm(damaged);

    await installOk({ flags: ["-Force"] });

    expect(existsSync(damaged)).toBe(true);
    expect(await layout()).toEqual({ versions: [manifest.version], current: `${manifest.version}\n` });
    expect(await sandbox.snapshot(sandbox.stateDir)).toBe(state);
  });

  it("treats an existing version without its node runtime as damaged and re-extracts it", async () => {
    await installOk();
    const node = join(sandbox.installDir, "versions", manifest.version, "node", "node.exe");
    await rm(node);

    await installOk();

    expect(existsSync(node)).toBe(true);
    expect(await readdir(join(sandbox.installDir, "versions"))).toEqual([manifest.version]);
  });

  it("leaves nothing behind when the archive download is cut off", async () => {
    server.setFault(archive, "drop-midway");

    const result = await install();

    expect(result.code).not.toBe(0);
    expect(result.out).toContain(archive);
    expect(existsSync(join(sandbox.installDir, "versions"))).toBe(false);
    expect(existsSync(join(sandbox.installDir, "current"))).toBe(false);
    expect(existsSync(shim())).toBe(false);
  });

  it("fails before creating anything when the install folder cannot be written", async () => {
    const blocker = join(sandbox.root, "not-a-folder");
    await writeFile(blocker, "a file, not a folder");

    const result = await install({ env: { RAD_AGENT_INSTALL_DIR: blocker } });

    expect(result.code).not.toBe(0);
    expect(result.out).toContain(blocker);
    expect((await stat(blocker)).isFile()).toBe(true);
  });

  it.skipIf(!allowUserPath)("adds the bin folder to the raw user PATH once", async () => {
    const binDir = join(sandbox.installDir, "bin");

    const touchUserPath = { env: { RAD_AGENT_NO_MODIFY_PATH: undefined } };
    await installOk(touchUserPath);
    const once = readUserPath();
    await installOk(touchUserPath);

    expect(once).toBe(userPathBefore ? `${userPathBefore.replace(/;$/, "")};${binDir}` : binDir);
    expect(readUserPath()).toBe(once);
  });

  it.skipIf(!hasGit)("does not prompt for or install Git when Git Bash is already there", async () => {
    const result = await install({ env: { RAD_AGENT_INSTALL_GIT: "yes" } });

    expect(result.code, result.out).toBe(0);
    expect(result.out).not.toContain(WINGET_POINTER);
    expect(existsSync(join(sandbox.installDir, "git"))).toBe(false);
  });

  it("installs without Git when it is declined, and points at winget at install and at launch", async () => {
    const env = await gitlessEnv("no");

    const result = await install({ env });

    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(WINGET_POINTER);
    expect(existsSync(join(sandbox.installDir, "git"))).toBe(false);
    expect(existsSync(stateSettings())).toBe(false);

    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox, env);
    expect(launched.code, launched.stderr).toBe(0);
    expect(launched.stdout).toContain("stub reply: hello");
    expect(launched.stderr).toContain(WINGET_POINTER);
  });

  it.skipIf(!allowNetwork)("installs Portable Git when asked, then launches with it and no pointer", async () => {
    const env = await gitlessEnv("yes");

    const result = await install({ env });

    expect(result.code, result.out).toBe(0);
    const bash = join(sandbox.installDir, "git", "bin", "bash.exe");
    expect(existsSync(bash)).toBe(true);
    expect(result.out).not.toContain(WINGET_POINTER);
    expect((await readdir(sandbox.installDir)).filter((name) => name.startsWith("git."))).toEqual([]);

    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox, env);
    expect(launched.code, launched.stderr).toBe(0);
    expect(launched.stderr).not.toContain(WINGET_POINTER);
    const settings = JSON.parse(await readFile(stateSettings(), "utf8")) as { shellPath?: string };
    expect(settings.shellPath?.toLowerCase()).toBe(bash.toLowerCase());
  }, 600_000);

  describe("with several versions", () => {
    let fake: Awaited<ReturnType<typeof createFakeReleases>>;
    let fakeServer: ReleaseServer;

    beforeAll(async () => {
      fake = await createFakeReleases(["0.0.1", "0.0.2", "0.0.3"], archive);
      fakeServer = await startReleaseServer({ releases: fake.releases, latest: "0.0.3" });
    });

    afterAll(async () => {
      await fakeServer?.close();
      await fake?.dispose();
    });

    const installVersion = (version: string, flags: string[] = []): Promise<void> =>
      installOk({ from: fakeServer, flags: ["-Version", version, ...flags], env: { RAD_AGENT_INSTALL_GIT: "no" } });

    it("prunes only when current moves, so re-runs and repairs keep the rollback version", async () => {
      await installVersion("0.0.1");
      await installVersion("0.0.2");
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2\n" });

      await installVersion("0.0.2");
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2\n" });

      await installVersion("0.0.2", ["-Force"]);
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2\n" });

      await installVersion("0.0.3");
      expect(await layout()).toEqual({ versions: ["0.0.2", "0.0.3"], current: "0.0.3\n" });
    }, 120_000);
  });

  describe("when the bundled Node cannot start", () => {
    let broken: Awaited<ReturnType<typeof createFakeReleases>>;
    let brokenServer: ReleaseServer;

    beforeAll(async () => {
      broken = await createFakeReleases(["0.0.1"], archive, { nodeStarts: false });
      brokenServer = await startReleaseServer({ releases: broken.releases, latest: "0.0.1" });
    });

    afterAll(async () => {
      await brokenServer?.close();
      await broken?.dispose();
    });

    it("stops with a plain message and installs nothing", async () => {
      const result = await install({ from: brokenServer, env: { RAD_AGENT_INSTALL_GIT: "no" } });

      expect(result.code).not.toBe(0);
      expect(result.out).toContain("bundled Node could not start");
      expect(result.out).toContain("Nothing was installed");
      expect(existsSync(join(sandbox.installDir, "current"))).toBe(false);
      expect(existsSync(shim())).toBe(false);
      expect(await readdir(join(sandbox.installDir, "versions"))).toEqual([]);
    });
  });

  describe("updating an installed copy", () => {
    let previousVersion: string;
    let previousDir: string;
    let updateServer: ReleaseServer;

    beforeAll(async () => {
      previousVersion = `${manifest.version}-e2e.1`;
      previousDir = await synthesizePreviousRelease(releaseDir!, currentTarget()!, previousVersion);
      updateServer = await startReleaseServer({
        releases: [
          { version: previousVersion, dir: previousDir },
          { version: manifest.version, dir: staged.dir },
        ],
        latest: manifest.version,
      });
    }, 600_000);

    afterAll(async () => {
      await updateServer?.close();
      if (previousDir) await rm(previousDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });

    afterEach(() => {
      updateServer.setFault(archive, null);
    });

    const update = (...args: string[]): Promise<RunResult> =>
      launchShim(shim(), ["update", ...args], sandbox, { RAD_AGENT_RELEASE_BASE_URL: updateServer.baseUrl });

    const launchWorks = async (prompt: string): Promise<void> => {
      const launched = await launchShim(shim(), ["-p", prompt, ...STUB_ARGS], sandbox);
      expect(launched.code, launched.stderr).toBe(0);
      expect(launched.stdout).toContain(`stub reply: ${prompt}`);
    };

    /** The version folder as files and mtimes, so a failed update can be shown to have left it alone. */
    const versionState = (version: string): Promise<unknown> => {
      const dir = join(sandbox.installDir, "versions", version);
      return Promise.resolve(tree(dir));
    };

    it("updates, rolls back and reinstalls, and ~/.rad comes through untouched", async () => {
      await installOk({ from: updateServer, flags: ["-Version", previousVersion], env: { RAD_AGENT_INSTALL_GIT: "no" } });
      const agentDir = join(sandbox.stateDir, "agent");
      const settingsFile = join(agentDir, "settings.json");
      await writeFile(join(agentDir, "auth.json"), JSON.stringify({ sentinel: { type: "api_key", key: "e2e-sentinel" } }));
      await writeFile(settingsFile, JSON.stringify({ extraKey: "keep me" }));
      await launchWorks("seed");
      const sessionsDir = join(agentDir, "sessions");
      const keptFiles = [
        join(agentDir, "auth.json"),
        join(agentDir, "models.json"),
        ...(await readdir(sessionsDir, { recursive: true })).filter((name) => name.endsWith(".jsonl")).map((name) => join(sessionsDir, name)),
      ];
      expect(keptFiles.length, "the seeding launch wrote a session file").toBeGreaterThan(2);
      const seeded = await Promise.all(keptFiles.map((file) => readFile(file)));
      const stateIntact = async (): Promise<void> => {
        expect(await Promise.all(keptFiles.map((file) => readFile(file)))).toEqual(seeded);
        expect(JSON.parse(await readFile(settingsFile, "utf8"))).toMatchObject({ extraKey: "keep me" });
      };

      const updated = await update();
      expect(updated.code, updated.stdout + updated.stderr).toBe(0);
      expect(updated.stdout).toContain(manifest.version);
      expect(await layout()).toEqual({ versions: [previousVersion, manifest.version].sort(), current: `${manifest.version}\n` });
      await stateIntact();
      await launchWorks("after update");
      expect((await update()).stdout, "the launch now runs the new build").toContain(`Already on ${manifest.version}`);
      await stateIntact();

      const rolledBack = await update(previousVersion);
      expect(rolledBack.code, rolledBack.stdout + rolledBack.stderr).toBe(0);
      expect((await layout()).current).toBe(`${previousVersion}\n`);
      await launchWorks("after rollback");
      expect((await update(previousVersion)).stdout, "the launch now runs the old build").toContain(`Already on ${previousVersion}`);
      await stateIntact();

      const reinstalled = await update(previousVersion, "--force");
      expect(reinstalled.code, reinstalled.stdout + reinstalled.stderr).toBe(0);
      // Windows cannot delete the folder of the build that is still running, so its `.old.` copy may linger until the next update.
      const reinstalledLayout = await layout();
      expect(reinstalledLayout.versions.filter((name) => !name.startsWith("."))).toEqual([previousVersion, manifest.version].sort());
      expect(reinstalledLayout.current).toBe(`${previousVersion}\n`);
      await launchWorks("after reinstall");
      await stateIntact();
    }, 900_000);

    it("changes nothing when the download is cut off or corrupted, and then recovers", async () => {
      await installOk({ from: updateServer, flags: ["-Version", previousVersion], env: { RAD_AGENT_INSTALL_GIT: "no" } });
      const before = await versionState(previousVersion);
      const unchanged = async (): Promise<void> => {
        expect(await layout()).toEqual({ versions: [previousVersion], current: `${previousVersion}\n` });
        expect(await versionState(previousVersion)).toEqual(before);
        expect((await readdir(sandbox.installDir)).sort()).toEqual(["bin", "current", "versions"]);
        await launchWorks("still here");
      };

      updateServer.setFault(archive, "drop-midway");
      const cutOff = await update();
      expect(cutOff.code).not.toBe(0);
      expect(cutOff.stderr).toContain("Error:");
      await unchanged();

      updateServer.setFault(archive, "corrupt");
      const corrupt = await update();
      expect(corrupt.code).not.toBe(0);
      expect(corrupt.stderr).toContain("checksum");
      await unchanged();

      updateServer.setFault(archive, null);
      const recovered = await update();
      expect(recovered.code, recovered.stdout + recovered.stderr).toBe(0);
      expect((await layout()).current).toBe(`${manifest.version}\n`);
    }, 900_000);
  });
});

import { existsSync } from "node:fs";
import { access, constants, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PRODUCT_NAME, runCommand, type RunResult } from "../support/rad-agent-process.js";
import { startReleaseServer, type ReleaseServer } from "../support/release-server.js";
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
const supported = process.platform === "linux" || process.platform === "darwin";
const skipReason = !supported
  ? "needs Linux or macOS"
  : !releaseDir
    ? "set RAD_AGENT_RELEASE_DIR to packager output for this machine"
    : undefined;

const MARKER = `# added by the ${PRODUCT_NAME} installer`;
const PROFILE_NAME = process.platform === "darwin" ? ".bash_profile" : ".bashrc";
const OTHER_PROFILE_NAME = process.platform === "darwin" ? ".bashrc" : ".bash_profile";

describe.skipIf(skipReason !== undefined)(`unix installer${skipReason ? ` (skipped: ${skipReason})` : ""}`, () => {
  let manifest: ReleaseManifest;
  let archive: string;
  let staged: Awaited<ReturnType<typeof stageRelease>>;
  let server: ReleaseServer;
  let sandbox: InstallSandbox;

  beforeAll(async () => {
    manifest = await readManifest(releaseDir!);
    archive = assetForHost(manifest);
    staged = await stageRelease(releaseDir!);
    server = await startReleaseServer({ releases: [{ version: manifest.version, dir: staged.dir }], latest: manifest.version });
  });

  afterAll(async () => {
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

  const shim = (): string => join(sandbox.binDir, "rad-agent");
  const profile = (name = PROFILE_NAME): string => join(sandbox.home, name);

  /** The real one-liner from the README, pointed at the local release server. */
  function install(args: string[] = [], extraEnv?: NodeJS.ProcessEnv, from: ReleaseServer = server): Promise<RunResult> {
    const line = `curl -fsSL ${from.baseUrl}/latest/download/install.sh | sh -s -- ${args.join(" ")}`;
    return runCommand(["/bin/sh", "-c", line], [], sandbox.installEnv(from.baseUrl, extraEnv), sandbox.cwd);
  }

  const installOk = async (args: string[] = ["--no-start", "--yes"], from: ReleaseServer = server): Promise<void> => {
    const result = await install(args, undefined, from);
    expect(result.code, result.stderr).toBe(0);
  };

  async function layout(): Promise<{ versions: string[]; current: string }> {
    return {
      versions: (await readdir(join(sandbox.installDir, "versions"))).sort(),
      current: (await readFile(join(sandbox.installDir, "current"), "utf8")).trim(),
    };
  }

  async function markerCount(name = PROFILE_NAME): Promise<number> {
    const text = await readFile(profile(name), "utf8");
    return text.split("\n").filter((line) => line.includes(MARKER)).length;
  }

  it("installs a fresh machine and puts one PATH line in the platform's bash profile", async () => {
    await installOk();

    expect(existsSync(join(sandbox.installDir, "versions", manifest.version, "build.json"))).toBe(true);
    expect(await layout()).toEqual({ versions: [manifest.version], current: manifest.version });
    await access(shim(), constants.X_OK);

    expect(await markerCount()).toBe(1);
    expect(await readFile(profile(), "utf8")).toContain(sandbox.binDir);
    expect(existsSync(profile(OTHER_PROFILE_NAME))).toBe(false);
  });

  it("launches through the shim and keeps its state in the sandbox ~/.rad", async () => {
    await installOk();

    const result = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("stub reply: hello");
    expect(existsSync(join(sandbox.stateDir, "agent", "sessions"))).toBe(true);
    expect(existsSync(join(sandbox.home, ".pi"))).toBe(false);
  });

  it("re-runs cleanly: same layout, one PATH line, state untouched", async () => {
    await installOk();
    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(launched.code, launched.stderr).toBe(0);
    const before = { layout: await layout(), state: await sandbox.snapshot(sandbox.stateDir) };

    await installOk();

    expect(await layout()).toEqual(before.layout);
    expect(await markerCount()).toBe(1);
    expect(await sandbox.snapshot(sandbox.stateDir)).toBe(before.state);
  });

  it("rejects a version that does not exist and changes nothing", async () => {
    await installOk();
    const before = await sandbox.snapshot(sandbox.root);

    const result = await install(["--version", "9.9.9", "--no-start", "--yes"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("9.9.9");
    expect(await sandbox.snapshot(sandbox.root)).toBe(before);
  });

  it("refuses a SHA256SUMS that does not match the archive and leaves the previous install intact", async () => {
    await installOk();
    const before = await sandbox.snapshot(sandbox.root);
    server.setBody("SHA256SUMS", withWrongDigest(await readFile(join(staged.dir, "SHA256SUMS"), "utf8"), archive));

    const result = await install(["--force", "--no-start", "--yes"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(archive);
    expect(await sandbox.snapshot(sandbox.root)).toBe(before);
    const launched = await launchShim(shim(), ["-p", "still here", ...STUB_ARGS], sandbox);
    expect(launched.stdout).toContain("stub reply: still here");
  });

  it("refuses a corrupted archive and leaves the previous install intact", async () => {
    await installOk();
    const before = await sandbox.snapshot(sandbox.root);
    server.setFault(archive, "corrupt");

    const result = await install(["--force", "--no-start", "--yes"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(archive);
    expect(await sandbox.snapshot(sandbox.root)).toBe(before);
  });

  it("keeps the installed version when asked for it by number", async () => {
    await installOk();
    const before = await layout();

    const result = await install(["--version", manifest.version, "--no-start", "--yes"]);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("already installed");
    expect(await layout()).toEqual(before);
  });

  it("with --no-modify-path edits no profile and prints what to add", async () => {
    const result = await install(["--no-modify-path", "--no-start"]);

    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(profile())).toBe(false);
    expect(existsSync(profile(OTHER_PROFILE_NAME))).toBe(false);
    expect(result.stdout).toContain(sandbox.binDir);
    await access(shim(), constants.X_OK);
  });

  it("restores a damaged version with --force without touching ~/.rad", async () => {
    await installOk();
    const launched = await launchShim(shim(), ["-p", "hello", ...STUB_ARGS], sandbox);
    expect(launched.code, launched.stderr).toBe(0);
    const state = await sandbox.snapshot(sandbox.stateDir);
    const damaged = join(sandbox.installDir, "versions", manifest.version, "app", "dist", "cli.js");
    await rm(damaged);

    await installOk(["--force", "--no-start", "--yes"]);

    expect(existsSync(damaged)).toBe(true);
    expect(await layout()).toEqual({ versions: [manifest.version], current: manifest.version });
    expect(await sandbox.snapshot(sandbox.stateDir)).toBe(state);
  });

  it("leaves nothing behind when the archive download is cut off", async () => {
    server.setFault(archive, "drop-midway");

    const result = await install(["--no-start", "--yes"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(archive);
    expect(existsSync(join(sandbox.installDir, "versions"))).toBe(false);
    expect(existsSync(join(sandbox.installDir, "current"))).toBe(false);
    expect(existsSync(shim())).toBe(false);
  });

  it("fails before creating anything when the install folder cannot be written", async () => {
    const blocker = join(sandbox.root, "not-a-folder");
    await writeFile(blocker, "a file, not a folder");

    const result = await install(["--no-start", "--yes"], { RAD_AGENT_INSTALL_DIR: blocker });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(blocker);
    expect((await stat(blocker)).isFile()).toBe(true);
    expect(existsSync(sandbox.binDir)).toBe(false);
    expect(existsSync(profile())).toBe(false);
  });

  it("fails before switching anything when the bin folder cannot be written", async () => {
    const blocker = join(sandbox.root, "bin-is-a-file");
    await writeFile(blocker, "a file, not a folder");

    const result = await install(["--no-start", "--yes"], { RAD_AGENT_BIN_DIR: blocker });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(blocker);
    expect((await stat(blocker)).isFile()).toBe(true);
    expect(existsSync(join(sandbox.installDir, "current"))).toBe(false);
    expect(existsSync(profile())).toBe(false);
  });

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

    const installVersion = (version: string, extra: string[] = []): Promise<void> =>
      installOk(["--version", version, "--no-start", "--yes", ...extra], fakeServer);

    it("prunes only when current moves, so re-runs and repairs keep the rollback version", async () => {
      await installVersion("0.0.1");
      await installVersion("0.0.2");
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2" });

      await installVersion("0.0.2");
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2" });

      await installVersion("0.0.2", ["--force"]);
      expect(await layout()).toEqual({ versions: ["0.0.1", "0.0.2"], current: "0.0.2" });

      await installVersion("0.0.3");
      expect(await layout()).toEqual({ versions: ["0.0.2", "0.0.3"], current: "0.0.3" });
    });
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
      const result = await install(["--no-start", "--yes"], undefined, brokenServer);

      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("bundled Node could not start");
      expect(result.stderr).toContain("Nothing was installed");
      expect(existsSync(join(sandbox.installDir, "current"))).toBe(false);
      expect(existsSync(shim())).toBe(false);
      expect(await readdir(join(sandbox.installDir, "versions"))).toEqual([]);
    });
  });
});

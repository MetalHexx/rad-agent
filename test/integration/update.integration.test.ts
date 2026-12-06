import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildLayout } from "../../src/layout.js";
import { proxyEnv, reachedPiDev, startCaptureProxy, type CaptureProxy } from "../support/capture-proxy.js";
import { PRODUCT_NAME, REPO_ROOT, mergeEnv, runCommand, type RunResult } from "../support/rad-agent-process.js";
import { startReleaseServer, type ReleaseServer } from "../support/release-server.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";

const buildDir = process.env.RAD_AGENT_BUILD_DIR;
const REMOTE_BASE = "https://updates.example.test/releases";
const NO_PROXY_ENV = { HTTP_PROXY: undefined, HTTPS_PROXY: undefined, ALL_PROXY: undefined };

describe.skipIf(!buildDir)(`update command${buildDir ? "" : " (skipped: set RAD_AGENT_BUILD_DIR to an extracted build)"}`, () => {
  let base: string;
  let installRoot: string;
  let launcher: string;
  let version: string;
  let server: ReleaseServer;
  let sandbox: Sandbox;
  let proxy: CaptureProxy;

  beforeAll(async () => {
    const info = JSON.parse(await readFile(join(buildDir!, "build.json"), "utf8")) as Record<string, string>;
    version = info["version"]!;
    base = await mkdtemp(join(tmpdir(), "rad-agent-update-it-"));
    installRoot = join(base, "install");
    const versionDir = join(installRoot, "versions", version);
    await mkdir(join(installRoot, "versions"), { recursive: true });
    await cp(buildDir!, versionDir, { recursive: true, verbatimSymlinks: true });
    await writeFile(join(installRoot, "current"), `${version}\n`);
    launcher = buildLayout.launcher(versionDir, process.platform);

    const releaseDir = join(base, "release");
    await mkdir(releaseDir, { recursive: true });
    const manifest = { version, name: PRODUCT_NAME, pi: info["pi"], node: info["node"], commit: info["commit"], assets: {} };
    await writeFile(join(releaseDir, "release.json"), JSON.stringify(manifest));
    server = await startReleaseServer({ releases: [{ version, dir: releaseDir }], latest: version });
  }, 300_000);

  afterAll(async () => {
    await server?.close();
    if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  beforeEach(async () => {
    sandbox = await createSandbox();
    proxy = await startCaptureProxy();
    server.requests.length = 0;
  });

  afterEach(async () => {
    await proxy.close();
    await sandbox.dispose();
  });

  const update = (args: string[], env: NodeJS.ProcessEnv = {}): Promise<RunResult> =>
    runCommand([launcher], args, mergeEnv(sandbox.env, { RAD_AGENT_RELEASE_BASE_URL: server.baseUrl, ...env }), sandbox.cwd);

  const SELF_FORMS: Array<[string, (version: string) => string[]]> = [
    ["", () => []],
    ["self", () => ["self"]],
    ["pi", () => ["pi"]],
    ["--self", () => ["--self"]],
    ["<this build's version>", (current) => [current]],
  ];

  it.each(SELF_FORMS)("talks only to the release server, never pi.dev, and honours NO_PROXY for it: update %s", async (_form, extra) => {
    const result = await update(["update", ...extra(version)], proxyEnv(proxy));

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Already on ${version}`);
    expect(server.requests.length).toBeGreaterThan(0);
    expect(proxy.hosts, "NO_PROXY covers the local release server").toEqual([]);
    expect(reachedPiDev(proxy)).toBe(false);
  });

  it("sends requests for a remote release host through HTTPS_PROXY and then says it could not reach it", async () => {
    const result = await update(["update"], { ...proxyEnv(proxy), RAD_AGENT_RELEASE_BASE_URL: REMOTE_BASE });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("couldn't reach updates.example.test");
    expect(proxy.hosts).toContain("updates.example.test");
    expect(reachedPiDev(proxy)).toBe(false);
  });

  it("uses the httpProxy setting from the agent settings when no proxy variable is set", async () => {
    const agentDir = join(sandbox.stateDir, "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ httpProxy: proxy.url }));

    const result = await update(["update"], { ...NO_PROXY_ENV, RAD_AGENT_RELEASE_BASE_URL: REMOTE_BASE });

    expect(result.code).toBe(1);
    expect(proxy.hosts).toContain("updates.example.test");
  });

  it("hands package updates to pi without touching the release server", async () => {
    const result = await update(["update", "--extensions"], proxyEnv(proxy));

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Packages are already up to date/);
    expect(server.requests).toEqual([]);
    expect(reachedPiDev(proxy)).toBe(false);
  });

  it("updates itself and then pi's packages for --all, inside its own agent folder", async () => {
    await sandbox.seedPersonalPi();
    const personalPi = join(sandbox.home, ".pi");
    const before = await sandbox.snapshot(personalPi);

    const result = await update(["update", "--all"], {
      ...proxyEnv(proxy),
      PI_CODING_AGENT_DIR: join(personalPi, "agent"),
    });

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Already on ${version}`);
    expect(result.stdout).toMatch(/Packages are already up to date/);
    expect(server.requests.length).toBeGreaterThan(0);
    expect(await sandbox.snapshot(personalPi)).toBe(before);
    expect(existsSync(join(sandbox.stateDir, "agent"))).toBe(true);
    expect(reachedPiDev(proxy)).toBe(false);
  });

  it("prints its own usage for --help, listing both forms, without any network", async () => {
    const result = await update(["update", "--help"]);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${PRODUCT_NAME} update`);
    expect(result.stdout).toContain("rad-agent update [version] [--force]");
    expect(result.stdout).toContain("rad-agent update --extensions");
    expect(server.requests).toEqual([]);
  });

  it("rejects a version combined with another target and prints the usage", async () => {
    const result = await update(["update", "0.2.0", "--all"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cannot be combined");
    expect(result.stderr).toContain("rad-agent update [version] [--force]");
    expect(server.requests).toEqual([]);
  });
});

const devEntry = join(REPO_ROOT, "dist", "cli.js");

describe.skipIf(!existsSync(devEntry))("update command from a development checkout", () => {
  let sandbox: Sandbox;
  beforeEach(async () => {
    sandbox = await createSandbox();
  });
  afterEach(async () => {
    await sandbox.dispose();
  });

  it("says it was not installed by the installer and shows the one-liner", async () => {
    const result = await runCommand([process.execPath, devEntry], ["update"], sandbox.env, sandbox.cwd);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("wasn't installed by the installer");
    expect(result.stderr).toMatch(/Reinstall with: (curl -fsSL .*install\.sh \| sh|irm .*install\.ps1 \| iex)/);
  });
});

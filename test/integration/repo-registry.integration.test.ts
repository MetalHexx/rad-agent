import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { borrowGitHubToken } from "../../src/registry/credentials.js";
import { GITHUB_API } from "../../src/registry/github.js";
import { findStanding } from "../../src/registry/recognize.js";
import { refreshRegistry } from "../../src/registry/refresh.js";
import { readCopy, registryFiles } from "../../src/registry/store.js";
import { indexRegistry } from "../../src/registry/tree.js";
import { proxyEnv, reachedPiDev, startCaptureProxy, type CaptureProxy } from "../support/capture-proxy.js";
import { ENV_GITHUB_API_URL } from "../../src/product.js";
import { REPO_ROOT, runOnce, startRpc } from "../support/rad-agent-process.js";
import { makeGitRepo } from "../support/registry-fixtures.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const TOOLS = ["repo_registry_browse", "repo_registry_show", "repo_registry_impact", "repo_registry_search", "repo_registry_bind"];

const REGISTRY = {
  meta: { schema_version: 1, source_sha: "0123456789abcdef0123456789abcdef01234567", generated_at: "2026-12-06T02:55:06Z" },
  repos: {
    alpha: {
      remote: "https://github.com/Example/Alpha",
      github: "Example/Alpha",
      default_branch: "main",
      description: "The alpha repository",
    },
  },
  repo_groups: {
    example: { kind: "domain", description: "The example umbrella", members: [] },
    core: { kind: "domain", description: "The core domain", members: ["alpha"], parent: "example" },
  },
};

describe("repo registry", () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let proxy: CaptureProxy;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
    proxy = await startCaptureProxy();
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
  });

  afterEach(async () => {
    await Promise.all([stub.close(), proxy.close()]);
    await sandbox.dispose();
  });

  async function seedRegistry(): Promise<void> {
    const dir = join(sandbox.stateDir, "builtin", "repo-registry");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ $schema: "./settings.schema.json", registry: "example/registry" }));
    await writeFile(join(dir, "registry.json"), JSON.stringify(REGISTRY, null, 2));
    await writeFile(join(dir, "registry.sync.json"), JSON.stringify({ publishedCommit: "a".repeat(40), fetchedAt: "2026-12-06T03:00:00.000Z" }));
  }

  const run = () => runOnce(["-p", "hello", ...STUB_ARGS, "--no-session"], sandbox, { ...proxyEnv(proxy), PI_OFFLINE: "1" });

  it("gives the model the five tools and the section when connected, inside a registered repo", async () => {
    await seedRegistry();
    makeGitRepo(sandbox.cwd, { origin: "git@github.com:example/alpha.git" });

    const result = await run();

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("stub reply: hello");
    const request = stub.requests.at(-1)!;
    expect(request.toolNames).toEqual(expect.arrayContaining(TOOLS));
    const sent = JSON.stringify(request.messages);
    expect(sent).toContain("<repo_registry>");
    expect(sent).toContain("alpha");
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
  });

  it("adds nothing when no registry is connected", async () => {
    makeGitRepo(sandbox.cwd, { origin: "git@github.com:example/alpha.git" });

    const result = await run();

    expect(result.code, result.stderr).toBe(0);
    const request = stub.requests.at(-1)!;
    expect(request.toolNames.filter((name) => name.startsWith("repo_registry_"))).toEqual([]);
    expect(JSON.stringify(request.messages)).not.toContain("<repo_registry>");
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
  });
});

describe("the startup refresh, against a local GitHub API", () => {
  let sandbox: Sandbox;
  let api: Server;
  let requests: string[];
  let apiUrl: string;

  beforeEach(async () => {
    sandbox = await createSandbox();
    requests = [];
    api = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const dir = join(sandbox.stateDir, "builtin", "repo-registry");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ registry: "example/registry" }));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => api.close(() => resolve()));
    await sandbox.dispose();
  });

  async function startUp(extra: string[]): Promise<void> {
    const rpc = startRpc(["--mode", "rpc", "--no-session", ...extra], sandbox, { [ENV_GITHUB_API_URL]: apiUrl });
    try {
      await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", 60_000);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } finally {
      await rpc.close();
    }
  }

  it("asks the registry's host for the published commit at startup", async () => {
    await startUp([]);
    expect(requests).toEqual(["GET /repos/example/registry/commits/published"]);
  });

  it("makes no request under --offline, so the host hands the extension pi's live environment", async () => {
    await startUp(["--offline"]);
    expect(requests).toEqual([]);
  });
});

describe.skipIf(!process.env["RAD_AGENT_TEST_NETWORK"])("the published registry (RAD_AGENT_TEST_NETWORK=1)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rr-network-"));
    mkdirSync(dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("recognises this repo as rad-agent, owned by the rad-orc domain", async (context) => {
    const files = registryFiles(dir);
    const token = await borrowGitHubToken(process.env);
    const outcome = await refreshRegistry({
      files,
      source: { apiBase: GITHUB_API, repo: "MetalHexx/rad-repo-registry", ...(token ? { token } : {}) },
      now: new Date(),
    });
    // The registry is private and GitHub answers "not found" to anyone it will not show it to. CI's own job token
    // is scoped to this repo, so there the answer is a 404 and not a failure of the code under test. Any other
    // failure (unreachable, a bad response, a copy that does not validate) still fails the test.
    if (outcome.kind === "failed" && (outcome.problem === "not-found" || outcome.problem === "access")) {
      context.skip("the credentials in this environment cannot read the private registry; set GH_TOKEN to a token that can");
    }
    expect(outcome.kind, JSON.stringify(outcome)).toBe("updated");

    const copy = readCopy(files);
    if (copy.kind !== "ok") throw new Error(`the downloaded copy is ${copy.kind}`);
    const index = indexRegistry(copy.registry);
    const standing = findStanding(index, REPO_ROOT, { bindings: {} });

    expect(standing.kind).toBe("registered");
    if (standing.kind !== "registered") return;
    expect(standing.repo).toBe("rad-agent");
    expect(index.ownerDomain("rad-agent")?.name).toBe("rad-orc");
  });
});

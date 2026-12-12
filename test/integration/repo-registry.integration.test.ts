import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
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
import { ENV_GITHUB_API_URL, PRODUCT } from "../../src/product.js";
import { MERGED_STAND_IN, MERGED_WORDS, WRITE_NO_UI } from "../../src/registry/write-answers.js";
import { startFakeGitHub, type FakeGitHub } from "../support/fake-github.js";
import { REPO_ROOT, runOnce, startRpc, type RpcSession } from "../support/rad-agent-process.js";
import { makeGitRepo } from "../support/registry-fixtures.js";
import { makeRegistrySource, type RegistrySource } from "../support/registry-source.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel, type StubReply } from "../support/stub-model-server.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const TOOLS = ["repo_registry_browse", "repo_registry_show", "repo_registry_impact", "repo_registry_search", "repo_registry_bind", "repo_registry_write"];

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

  it("gives the model the six tools and the section when connected, inside a registered repo", async () => {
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

const PUBLISHED = {
  meta: { schema_version: 1, source_sha: "0123456789abcdef0123456789abcdef01234567", generated_at: "2026-12-06T02:55:06Z" },
  repos: {
    "pay-api": { remote: "https://github.com/Acme/pay-api", github: "Acme/pay-api", default_branch: "main", description: "Payments API" },
    ledger: { remote: "https://github.com/Acme/ledger", github: "Acme/ledger", default_branch: "main", description: "The ledger" },
    web: { remote: "https://github.com/Acme/web", github: "Acme/web", default_branch: "main", description: "The web app" },
  },
  repo_groups: {
    acme: { kind: "domain", description: "Acme", members: [] },
    payments: { kind: "domain", description: "Payments", members: ["pay-api", "ledger"], parent: "acme" },
    storefront: { kind: "deployable", description: "The storefront", members: ["web"], uses: ["pay-api"], parent: "acme" },
  },
};

const KEEP_PERSONAL = "Keep it personal (this machine only)";
const SHARE_IT = "Share it (open a pull request)";
const ADD_BETA = { action: "add", domain: "payments", description: "The beta repository" };

type Answer = { select: string } | { confirm: boolean } | { input: string | undefined };

/** The tool result text the model was sent back: the last `tool` message of the request at `index`. */
function toolResult(stub: StubModel, index: number): string {
  const messages = stub.requests[index]?.messages as Array<{ role?: string; content?: unknown }> | undefined;
  const last = [...(messages ?? [])].reverse().find((message) => message.role === "tool");
  const content = last?.content;
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((part) => String((part as { text?: unknown }).text ?? "")).join("") : "";
}

/** Calls the write tool once with `args`, then closes with text once the tool's result comes back. */
const callWriteTool =
  (args: Record<string, unknown>) =>
  (req: { messages: unknown[] }): StubReply => {
    const last = req.messages.at(-1) as { role?: string } | undefined;
    return last?.role === "tool" ? { text: "done" } : { toolCall: { name: "repo_registry_write", arguments: args } };
  };

describe("registry writes, against the fixture registry and a fake GitHub API", () => {
  let sandbox: Sandbox;
  let source: RegistrySource;
  let github: FakeGitHub;
  let stub: StubModel | undefined;
  const personalFile = () => join(sandbox.stateDir, "builtin", "repo-registry", "registry.personal.json");
  const readPersonalFile = () => JSON.parse(readFileSync(personalFile(), "utf8")) as { repos: Record<string, Record<string, unknown>> };
  const bindingsFile = () => join(sandbox.stateDir, "builtin", "repo-registry", "registry.local.json");
  const readBindingsFile = () => JSON.parse(readFileSync(bindingsFile(), "utf8")) as { bindings: Record<string, { path: string }> };

  beforeEach(async () => {
    sandbox = await createSandbox();
    source = makeRegistrySource(join(sandbox.root, "registry-source"));
    github = await startFakeGitHub({ registry: source.registry, login: "tester" });
    makeGitRepo(sandbox.cwd, { origin: "https://github.com/Example/Beta" });
    const dir = join(sandbox.stateDir, "builtin", "repo-registry");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ registry: source.registry }));
    await writeFile(join(dir, "registry.json"), JSON.stringify(PUBLISHED, null, 2));
    await writeFile(join(dir, "registry.sync.json"), JSON.stringify({ publishedCommit: "a".repeat(40), fetchedAt: "2026-12-06T03:00:00.000Z" }));
  });

  afterEach(async () => {
    await Promise.all([stub?.close(), github.close()]);
    stub = undefined;
    await sandbox.dispose();
  });

  const env = () => ({
    GIT_CONFIG_GLOBAL: source.env["GIT_CONFIG_GLOBAL"],
    GIT_CONFIG_NOSYSTEM: source.env["GIT_CONFIG_NOSYSTEM"],
    GH_TOKEN: source.env["GH_TOKEN"],
    [ENV_GITHUB_API_URL]: github.url,
    PI_OFFLINE: "1",
  });

  async function startModel(args: Record<string, unknown>): Promise<string[]> {
    stub = await startStubModel({ reply: callWriteTool(args) });
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    return ["--provider", "stub", "--model", "stub-model", "--no-session"];
  }

  /** Answers the next dialogs in order, checking each is the kind and offers the option expected. */
  async function answer(rpc: RpcSession, answers: Answer[]): Promise<void> {
    const seen = new Set<unknown>();
    for (const given of answers) {
      const request = await rpc.waitFor(
        (r) => r.type === "extension_ui_request" && (r.method === "select" || r.method === "confirm" || r.method === "input") && !seen.has(r.id),
        120_000,
      );
      seen.add(request.id);
      if ("select" in given) {
        expect(request.method).toBe("select");
        expect(request.options).toContain(given.select);
        rpc.send({ type: "extension_ui_response", id: request.id, value: given.select });
      } else if ("input" in given) {
        expect(request.method).toBe("input");
        expect(String(request.title)).toContain("Why are you proposing this?");
        rpc.send(given.input === undefined ? { type: "extension_ui_response", id: request.id, cancelled: true } : { type: "extension_ui_response", id: request.id, value: given.input });
      } else {
        expect(request.method).toBe("confirm");
        rpc.send({ type: "extension_ui_response", id: request.id, confirmed: given.confirm });
      }
    }
  }

  /** Starts real pi over RPC, asks the model to act, answers `answers` and waits for the turn to end. */
  async function runWrite(args: Record<string, unknown>, answers: Answer[]): Promise<string> {
    const rpc = startRpc(["--mode", "rpc", ...(await startModel(args))], sandbox, env());
    try {
      await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", 60_000);
      rpc.send({ id: "p1", type: "prompt", message: "register this repo" });
      await answer(rpc, answers);
      await rpc.waitFor((r) => r.type === "agent_end", 120_000);
      return toolResult(stub!, 1);
    } finally {
      await rpc.close();
    }
  }

  it("keeps a repo personal on this machine", async () => {
    const result = await runWrite(ADD_BETA, [{ select: KEEP_PERSONAL }]);

    expect(result).toContain("personal");
    expect(readPersonalFile().repos["beta"]).toMatchObject({ github: "Example/Beta", domain: "payments" });
    expect(readPersonalFile().repos["beta"]).not.toHaveProperty("promotion");
    expect(result).toContain("is recorded as where");
    expect(Object.keys(readBindingsFile().bindings)).toEqual(["beta"]);
    expect(realpathSync(readBindingsFile().bindings["beta"]!.path)).toBe(realpathSync(sandbox.cwd));
    expect(source.branches()).toEqual(["main"]);
    expect(github.requests.filter((r) => r.method === "POST")).toEqual([]);
  }, 240_000);

  it("shares a repo as a pull request on the registry, with no token sent to the fake API", async () => {
    const result = await runWrite(ADD_BETA, [{ select: SHARE_IT }, { input: "Needed for the beta rollout" }, { confirm: true }]);

    expect(result).toContain("Pull request #1");
    const branches = source.branches().filter((name) => name.startsWith(`${PRODUCT.command}/add-beta-`));
    expect(branches).toHaveLength(1);
    const domainFile = source.readAt(branches[0]!, "registry/acme/payments.yml");
    expect(domainFile).toMatch(/^ {2}beta:$/m);
    expect(domainFile).toMatch(/^ {6}- beta$/m);

    const opened = github.requests.filter((r) => r.method === "POST" && r.path === `/repos/${source.registry}/pulls`);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.body).toMatchObject({ head: branches[0], base: "main" });
    const description = (opened[0]!.body as { body: string }).body;
    expect(description).toContain("## What changes");
    expect(description).toContain("## Why\n\nNeeded for the beta rollout");
    expect(description).toContain("- GitHub: `Example/Beta`");
    expect(readPersonalFile().repos["beta"]?.["promotion"]).toMatchObject({ state: "pending", url: `https://github.com/${source.registry}/pull/1` });
    expect(result).toContain("is recorded as where");
    expect(realpathSync(readBindingsFile().bindings["beta"]!.path)).toBe(realpathSync(sandbox.cwd));
    expect(github.requests.filter((r) => r.authorization !== undefined)).toEqual([]);
  }, 300_000);

  it("merges a pull request the person owns, after two yeses", async () => {
    const result = await runWrite({ action: "merge", pr: 1 }, [{ confirm: true }, { confirm: true }]);

    expect(result).toContain(MERGED_WORDS);
    expect(result).not.toContain(MERGED_STAND_IN);
    const merges = github.requests.filter((r) => r.method === "PUT" && r.path === `/repos/${source.registry}/pulls/1/merge`);
    expect(merges).toHaveLength(1);
    expect(merges[0]!.body).toEqual({ merge_method: "merge", sha: "b".repeat(40) });
    expect(github.requests.filter((r) => r.authorization !== undefined)).toEqual([]);
  }, 240_000);

  it("merges and deletes the branch the tool made, only after the merge, when the person chooses to", async () => {
    const branch = `${PRODUCT.command}/add-beta-20261212-080000`;
    github.pull.headRef = branch;
    const result = await runWrite({ action: "merge", pr: 1 }, [{ confirm: true }, { select: "Merge and delete the branch" }]);

    expect(result).toContain(MERGED_WORDS);
    expect(result).toContain(`The branch "${branch}" was deleted.`);
    const sent = github.requests.filter((r) => r.method === "PUT" || r.method === "DELETE").map((r) => `${r.method} ${r.path}`);
    expect(sent).toEqual([`PUT /repos/${source.registry}/pulls/1/merge`, `DELETE /repos/${source.registry}/git/refs/heads/${branch}`]);
    expect(github.requests.filter((r) => r.authorization !== undefined)).toEqual([]);
  }, 240_000);

  it("keeps the merge and says so when GitHub will not delete the branch", async () => {
    github.pull.headRef = `${PRODUCT.command}/add-beta-20261212-080000`;
    github.pull.deleteStatus = 403;
    const result = await runWrite({ action: "merge", pr: 1 }, [{ confirm: true }, { select: "Merge and delete the branch" }]);

    expect(result).toContain(MERGED_WORDS);
    expect(result).toContain("wouldn't let");
    expect(github.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
  }, 240_000);

  it("leaves a branch alone when the person only merges, or when it is not the tool's own", async () => {
    github.pull.headRef = `${PRODUCT.command}/add-beta-20261212-080000`;
    const plain = await runWrite({ action: "merge", pr: 1 }, [{ confirm: true }, { select: "Merge" }]);
    expect(plain).toContain(MERGED_WORDS);
    expect(plain).not.toContain("branch");
    expect(github.requests.filter((r) => r.method === "DELETE")).toEqual([]);
  }, 240_000);

  it("does nothing without a person at the keyboard", async () => {
    const run = await runOnce(["-p", "register this repo", ...(await startModel(ADD_BETA))], sandbox, env());

    expect(run.code, run.stderr).toBe(0);
    expect(toolResult(stub!, 1)).toContain(WRITE_NO_UI);
    expect(existsSync(personalFile())).toBe(false);
    expect(existsSync(bindingsFile())).toBe(false);
    expect(source.branches()).toEqual(["main"]);
    expect(github.requests.filter((r) => r.method !== "GET")).toEqual([]);
  }, 240_000);
});

// The registry is private, so this test needs the tester's own GitHub access. It is a local check only: CI sets `CI`
// and never runs it. Locally a "not found" is a real failure (a bad token, a wrong account), so nothing here skips it.
const inCi = !["", "0", "false"].includes(process.env["CI"] ?? "");
describe.skipIf(!process.env["RAD_AGENT_TEST_NETWORK"] || inCi)("the published registry (RAD_AGENT_TEST_NETWORK=1, not in CI)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rr-network-"));
    mkdirSync(dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("recognises this repo as rad-agent, owned by the rad-orc domain", async () => {
    const files = registryFiles(dir);
    const token = await borrowGitHubToken(process.env);
    const outcome = await refreshRegistry({
      files,
      source: { apiBase: GITHUB_API, repo: "MetalHexx/rad-repo-registry", ...(token ? { token } : {}) },
      now: new Date(),
    });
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

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRepoRegistryExtension, type RepoRegistryExtensionOptions } from "../../../src/extensions/repo-registry/index.js";
import { PRODUCT } from "../../../src/product.js";
import { HABITS } from "../../../src/registry/awareness.js";
import type { FetchLike } from "../../../src/registry/github.js";
import { readSyncState, registryFiles } from "../../../src/registry/store.js";
import { generateRegistry, makeGitRepo, smallRegistries } from "../../support/registry-fixtures.js";
import { createFakePi, type FakeOptions } from "./fake-pi.js";

const SHA = "a".repeat(40);
const text = (value: unknown): string => JSON.stringify(value, null, 1);
const SMALL = text(smallRegistries.uses);
const BIGGER = text(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: 3 }));
const SMALLER = text(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: 1 }));

let root: string;
let stateDir: string;
let registryDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rr-ext-"));
  stateDir = join(root, "state");
  registryDir = join(stateDir, "builtin", "repo-registry");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function seed(o: { settings?: unknown; copy?: string; sync?: unknown; bindings?: unknown } = {}): void {
  mkdirSync(registryDir, { recursive: true });
  const settings = "settings" in o ? o.settings : { registry: "Acme/registry" };
  if (settings !== undefined) writeFileSync(join(registryDir, "settings.json"), typeof settings === "string" ? settings : text(settings));
  if (o.copy !== undefined) writeFileSync(join(registryDir, "registry.json"), o.copy);
  if (o.sync !== undefined) writeFileSync(join(registryDir, "registry.sync.json"), text(o.sync));
  if (o.bindings !== undefined) writeFileSync(join(registryDir, "registry.local.json"), text(o.bindings));
}

interface Server {
  content: string;
  /** Holds every request until released. */
  gate?: Promise<void>;
  fail?: boolean;
}

function serve(server: Server) {
  const urls: string[] = [];
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    await server.gate;
    if (server.fail) throw new Error("offline");
    return new Response(url.includes("/commits/") ? SHA : server.content);
  };
  return { urls, fetch };
}

const noCredentials = vi.fn(async () => ({ code: 1, stdout: "", stderr: "" }));

function setup(
  server: Server = { content: SMALL },
  fake: FakeOptions = {},
  extra: Partial<RepoRegistryExtensionOptions> = {},
) {
  const net = serve(server);
  const env: NodeJS.ProcessEnv = {};
  const f = createFakePi(fake);
  createRepoRegistryExtension({
    product: PRODUCT,
    stateDir,
    env,
    githubApi: "http://127.0.0.1:1",
    now: () => new Date("2026-12-08T10:00:00.000Z"),
    fetch: net.fetch,
    run: noCredentials,
    ...extra,
  })(f.pi);
  const call = async (tool: string, params: unknown): Promise<string> => {
    const def = f.tools.get(tool) as { execute(id: string, params: unknown): Promise<{ content: { text: string }[] }> };
    return (await def.execute("id", params)).content[0]!.text;
  };
  const start = (reason = "startup") => f.emit("session_start", { reason });
  const section = async (): Promise<string | undefined> =>
    ((await f.emit("before_agent_start")) as { systemPromptOptions: { sections: Record<string, string> } }).systemPromptOptions.sections["repo_registry"];
  return { ...f, net, env, call, start, section };
}

const settle = (net: { urls: string[] }, count: number) => vi.waitFor(() => expect(net.urls.length).toBeGreaterThanOrEqual(count));
const idle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const QUERY_TOOLS = ["repo_registry_browse", "repo_registry_show", "repo_registry_impact", "repo_registry_search"];
const ALL_TOOLS = [...QUERY_TOOLS, "repo_registry_bind"];

describe("load", () => {
  it("registers no tools and sets no section without a registry setting", async () => {
    seed({ settings: undefined, copy: SMALL });
    const t = setup();
    await t.start();
    expect([...t.tools.keys()]).toEqual([]);
    expect(await t.section()).toBeUndefined();
    await idle();
    expect(t.net.urls).toEqual([]);
  });

  it("never creates the folder, and writes the schema copy only into an existing one", () => {
    expect(existsSync(registryDir)).toBe(false);
    setup();
    expect(existsSync(registryDir)).toBe(false);
    seed();
    setup();
    const schema = JSON.parse(readFileSync(join(registryDir, "settings.schema.json"), "utf8")) as { title: string };
    expect(schema.title).toBe(`${PRODUCT.name} repo registry settings`);
  });

  it("adds a schema copy that cannot be written to the one startup settings notice", async () => {
    seed();
    mkdirSync(join(registryDir, "settings.schema.json"));
    const t = setup();
    await t.start();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("settings.schema.json could not be written"), "error");
    expect(t.notify.mock.calls.filter(([, level]) => level === "error")).toHaveLength(1);
  });

  it("registers the four query tools and the bind tool, with fixed text", () => {
    seed({ copy: SMALL });
    const t = setup();
    expect([...t.tools.keys()].sort()).toEqual([...ALL_TOOLS].sort());
    for (const def of t.tools.values() as Iterable<{ description: string; promptSnippet: string; promptGuidelines: string[]; annotations: unknown }>) {
      expect(def.description).not.toMatch(/\d|pay-api|ledger|payments|acme/i);
      expect(def.annotations).toEqual(
        (def as { name?: string }).name === "repo_registry_bind" ? { readOnlyHint: false, destructiveHint: false } : { readOnlyHint: true },
      );
      expect(def.promptSnippet).not.toContain("\n");
    }
    const habits = [...t.tools.values()].flatMap((def) => (def as { promptGuidelines?: string[] }).promptGuidelines ?? []);
    expect(new Set(habits)).toEqual(new Set(HABITS));
  });
});

describe("the section", () => {
  it("is identical across consecutive runs and never reflects a later refresh", async () => {
    seed({ copy: text(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: 1 })) });
    const t = setup({ content: BIGGER }, { cwd: root });
    await t.start();
    const first = await t.section();
    expect(first).toContain("1 repo in 1 domain");
    await settle(t.net, 2);
    await vi.waitFor(async () => expect(await t.call("repo_registry_search", { query: "repo-2" })).toContain("repo-2"));
    expect(await t.section()).toBe(first);
    expect(await t.section()).toBe(first);
  });

  it("adds the habits only under a custom system prompt", async () => {
    seed({ copy: SMALL });
    const plain = setup({ content: SMALL }, { cwd: root, mode: "print" });
    await plain.start();
    const withHabits = setup({ content: SMALL }, { cwd: root, mode: "print", systemPrompt: { customPrompt: "my prompt" } });
    await withHabits.start();
    expect(await plain.section()).not.toContain(HABITS[0]);
    for (const habit of HABITS) expect(await withHabits.section()).toContain(habit);
  });

  it("states where the agent stands, from real folders", async () => {
    seed({ copy: SMALL });
    const registered = makeGitRepo(join(root, "pay-api"), { origin: "https://github.com/Acme/pay-api" });
    const stranger = makeGitRepo(join(root, "stranger"), { origin: "https://github.com/other/thing" });
    const elsewhere = join(root, "nowhere");
    mkdirSync(elsewhere);

    const sections: string[] = [];
    for (const cwd of [registered, stranger, elsewhere]) {
      const t = setup({ content: SMALL }, { cwd, mode: "print" });
      await t.start();
      sections.push((await t.section())!);
    }
    expect(sections[0]).toContain("You're in pay-api");
    expect(sections[1]).toContain("isn't in the registry");
    expect(sections[2]).toContain("outside any registered repo");
  });

  it("is not set when there is no copy, and the tools say it is not available", async () => {
    seed({});
    const t = setup({ content: SMALL, fail: true }, { cwd: root });
    await t.start();
    expect(await t.section()).toBeUndefined();
    expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("The repo registry is not available: no copy yet");
    await settle(t.net, 1);
    await vi.waitFor(async () => expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("couldn't reach GitHub"));
    expect(await t.section()).toBeUndefined();
  });
});

describe("the tools", () => {
  it("answer from the copy and answer a bad call with a usage line instead of throwing", async () => {
    seed({ copy: SMALL });
    const t = setup({ content: SMALL }, { cwd: root, mode: "print" });
    await t.start();
    expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("pay-api");
    expect(await t.call("repo_registry_show", { repo: "  " })).toMatch(/^Usage: repo_registry_show/);
    expect(await t.call("repo_registry_impact", undefined)).toMatch(/^Usage: repo_registry_impact/);
    expect(await t.call("repo_registry_search", { query: 7 })).toMatch(/^Usage: repo_registry_search/);
    expect(await t.call("repo_registry_browse", { page: "x" })).toContain("payments");
  });

  it("tell the agent repo setup is not done until the bindings file exists, read at call time", async () => {
    seed({ copy: SMALL });
    const t = setup({ content: SMALL }, { cwd: root, mode: "print" });
    await t.start();
    const before = await t.call("repo_registry_show", { repo: "pay-api" });
    expect(before).toContain("repo setup has not been done on this machine");
    expect(before).not.toMatch(/not on this machine/i);

    // The first bind writes the file; the same session's next answer must notice without a restart.
    writeFileSync(join(registryDir, "registry.local.json"), text({ bindings: {} }));
    const after = await t.call("repo_registry_show", { repo: "pay-api" });
    expect(after).toContain("No location is recorded for this repo on this machine.");
    expect(after).not.toContain("setup has not been done");
  });

  it("say the last refresh failed when the sync state records it", async () => {
    seed({ copy: SMALL, sync: { lastRefresh: { at: "2026-12-07T00:00:00.000Z", ok: false, problem: "unreachable" } } });
    const t = setup({ content: SMALL }, { cwd: root, mode: "print" });
    await t.start();
    expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("Last refresh failed; this copy is from 2026-12-06");
  });
});

describe("the refresh", () => {
  it("feeds the tools mid-session and raises the notice the setting asks for", async () => {
    seed({ copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root });
    await t.start();
    expect(await t.call("repo_registry_search", { query: "repo-2" })).not.toContain("umbrella-0-domain-0-repo-2");
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalled());
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith("Repo registry updated", "info");
    expect(await t.call("repo_registry_search", { query: "repo-2" })).toContain("umbrella-0-domain-0-repo-2");
    expect(readSyncState(registryFiles(registryDir)).publishedCommit).toBe(SHA);
  });

  it("stays quiet when the setting is off", async () => {
    seed({ settings: { registry: "Acme/registry", syncSuccessNotice: "off" }, copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root });
    await t.start();
    await settle(t.net, 2);
    await vi.waitFor(async () => expect(await t.call("repo_registry_search", { query: "repo-2" })).toContain("repo-2"));
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("raises an error notice when a refresh fails over a saved copy", async () => {
    seed({ copy: SMALL });
    const t = setup({ content: SMALL, fail: true }, { cwd: root });
    await t.start();
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalled());
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("refresh failed"), "error");
    expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("Last refresh failed");
  });

  it("also runs in rpc mode", async () => {
    seed({ copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root, mode: "rpc" });
    await t.start();
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalledTimes(1));
  });

  it.each(["print", "json"] as const)("does not run in %s mode", async (mode) => {
    seed({ copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root, mode });
    await t.start();
    await idle();
    expect(t.net.urls).toEqual([]);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("does not run when PI_OFFLINE is set after the factory ran", async () => {
    seed({ copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root });
    t.env["PI_OFFLINE"] = "1";
    await t.start();
    await idle();
    expect(t.net.urls).toEqual([]);
  });

  it("does not run for a session that is not a startup, and rebuilds without notices", async () => {
    seed({ copy: SMALLER });
    const t = setup({ content: BIGGER }, { cwd: root });
    await t.start("reload");
    await idle();
    expect(t.net.urls).toEqual([]);
    expect(t.notify).not.toHaveBeenCalled();
    expect(await t.section()).toContain("1 repo in 1 domain");
  });

  it("raises nothing after shutdown, but still lands the copy", async () => {
    seed({ copy: SMALLER });
    let release!: () => void;
    const t = setup({ content: BIGGER, gate: new Promise<void>((resolve) => (release = resolve)) }, { cwd: root });
    await t.start();
    await t.emit("session_shutdown");
    release();
    await vi.waitFor(async () => expect(await t.call("repo_registry_search", { query: "repo-2" })).toContain("repo-2"));
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("swallows a notice against a stale ctx", async () => {
    seed({ copy: SMALLER });
    let release!: () => void;
    const t = setup({ content: BIGGER, gate: new Promise<void>((resolve) => (release = resolve)) }, { cwd: root });
    await t.start();
    t.invalidate();
    release();
    await vi.waitFor(async () => expect(await t.call("repo_registry_search", { query: "repo-2" })).toContain("repo-2"));
    await idle();
    expect(t.notify).not.toHaveBeenCalled();
  });
});

describe("startup notices", () => {
  it("reports an unparseable settings file once, though no registry resolves", async () => {
    seed({ settings: "{ not json" });
    const t = setup();
    await t.start();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("Repo registry settings"), "error");
    expect([...t.tools.keys()]).toEqual([]);
  });

  it("reports an invalid registry value and keeps the registry unset", async () => {
    seed({ settings: { registry: "not a repo" } });
    const t = setup();
    await t.start();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("registry"), "error");
    expect([...t.tools.keys()]).toEqual([]);
  });

  it("reports nothing for settings problems outside a UI", async () => {
    seed({ settings: "{ not json" });
    const t = setup({ content: SMALL }, { mode: "print" });
    await t.start();
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("reports a damaged copy once and says so to the tools", async () => {
    seed({ copy: "{ damaged" });
    const t = setup({ content: SMALL, fail: true }, { cwd: root });
    await t.start();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("damaged"), "error");
    expect(t.notify.mock.calls.filter(([message]) => String(message).includes("damaged"))).toHaveLength(1);
    expect(await t.call("repo_registry_show", { repo: "pay-api" })).toContain("the local copy is damaged");
  });

  it("reports a copy from a newer schema in the too-new words", async () => {
    seed({ copy: text({ ...JSON.parse(SMALL), meta: { ...JSON.parse(SMALL).meta, schema_version: 99 } }) });
    const t = setup({ content: SMALL, fail: true }, { cwd: root });
    await t.start();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("needs a newer"), "error");
  });

  it("reports an unreadable bindings file once and carries on with none", async () => {
    seed({ copy: SMALL });
    writeFileSync(join(registryDir, "registry.local.json"), "{ nope");
    const t = setup({ content: SMALL }, { cwd: root });
    await t.start();
    expect(t.notify.mock.calls.filter(([, level]) => level === "error")).toHaveLength(1);
    expect(await t.section()).toBeDefined();
  });
});

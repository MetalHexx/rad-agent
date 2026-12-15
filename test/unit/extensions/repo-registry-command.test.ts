import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRepoRegistryExtension } from "../../../src/extensions/repo-registry/index.js";
import { PRODUCT } from "../../../src/product.js";
import type { FetchLike } from "../../../src/registry/github.js";
import { refreshProblemWords } from "../../../src/registry/notices.js";
import type { RunCommand } from "../../../src/registry/run.js";
import { generateRegistry, makeGitRepo, smallRegistries } from "../../support/registry-fixtures.js";
import { createFakePi } from "./fake-pi.js";

const SHA = "a".repeat(40);
const json = (value: unknown): string => JSON.stringify(value, null, 1);
const SMALL = json(smallRegistries.uses);
const BIGGER = json(generateRegistry({ umbrellas: 1, domainsPerUmbrella: 1, reposPerDomain: 4 }));
const REMOTE = "https://github.com/Acme/pay-api";

let root: string;
let stateDir: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rr-cmd-"));
  stateDir = join(root, "state");
  dir = join(stateDir, "builtin", "repo-registry");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function seed(o: { settings?: unknown; copy?: string; sync?: unknown; bindings?: unknown } = {}): void {
  mkdirSync(dir, { recursive: true });
  if (o.settings !== undefined) writeFileSync(join(dir, "settings.json"), json(o.settings));
  if (o.copy !== undefined) writeFileSync(join(dir, "registry.json"), o.copy);
  if (o.sync !== undefined) writeFileSync(join(dir, "registry.sync.json"), json(o.sync));
  if (o.bindings !== undefined) writeFileSync(join(dir, "registry.local.json"), json(o.bindings));
}
const read = (name: string): string => readFileSync(join(dir, name), "utf8");
const readJson = (name: string): Record<string, unknown> => JSON.parse(read(name)) as Record<string, unknown>;

interface Server {
  content: string;
  fail?: boolean;
  commit?: string;
  /** Answers a GitHub API request the registry copy does not serve, as JSON; `undefined` leaves it to the copy. */
  api?: (url: string) => unknown;
}

function harness(server: Server = { content: SMALL }, env: NodeJS.ProcessEnv = {}) {
  const urls: string[] = [];
  const settingsWhenFetched: boolean[] = [];
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    settingsWhenFetched.push(existsSync(join(dir, "settings.json")));
    if (server.fail) throw new Error("offline");
    const api = server.api?.(url);
    if (api !== undefined) return new Response(JSON.stringify(api));
    return new Response(url.includes("/commits/") ? (server.commit ?? SHA) : server.content);
  };
  const clones: string[][] = [];
  const fakeGit: RunCommand = async (file, args) => {
    if (file === "git" && args[0] === "clone") {
      clones.push(args);
      makeGitRepo(args[3]!, { origin: args[2]! });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  const cwd = join(root, "work");
  mkdirSync(cwd, { recursive: true });
  const f = createFakePi({ cwd });
  createRepoRegistryExtension({
    product: PRODUCT,
    stateDir,
    env,
    githubApi: "http://127.0.0.1:1",
    now: () => new Date("2026-12-08T10:00:00.000Z"),
    fetch,
    run: fakeGit,
  })(f.pi);
  const command = f.commands.get("repo-registry") as { description: string; handler(args: string, ctx: unknown): Promise<void> };
  const notices = (): Array<[string, string | undefined]> => f.notify.mock.calls.map(([message, level]) => [message, level]);
  let started = false;
  const run = async (): Promise<void> => {
    if (!started) {
      started = true;
      await f.emit("session_start", { reason: "reload" });
    }
    await command.handler("", f.ctx);
  };
  return { ...f, command, run, urls, settingsWhenFetched, clones, notices, cwd };
}

/** Answers `input` with each value in turn, then `undefined`. */
const typing = (h: ReturnType<typeof harness>, ...answers: Array<string | undefined>): void => {
  for (const answer of answers) h.input.mockResolvedValueOnce(answer);
};
const titleOf = (h: ReturnType<typeof harness>): string => String(h.select.mock.calls[0]![0]);

describe("registration", () => {
  it("is always registered, described with the product name, and adds the bind tool only when connected", () => {
    const off = harness();
    expect(off.command.description).toBe(`Connect ${PRODUCT.name} to a repo registry on GitHub, or see its status`);
    expect([...off.tools.keys()]).toEqual([]);

    seed({ settings: { registry: "Acme/registry" } });
    const on = harness();
    expect(on.commands.has("repo-registry")).toBe(true);
    expect([...on.tools.keys()]).toContain("repo_registry_bind");
  });
});

describe("setup", () => {
  it("fetches and validates the first copy before writing settings.json, then points to /reload", async () => {
    const h = harness();
    typing(h, "Acme/registry");
    await h.run();

    expect(h.input).toHaveBeenCalledWith("Repo registry on GitHub (owner/name, or its address)", "owner/name");
    expect(h.settingsWhenFetched).toEqual([false, false]);
    const settings = readJson("settings.json");
    expect(Object.keys(settings)[0]).toBe("$schema");
    expect(settings["registry"]).toBe("Acme/registry");
    expect(readJson("registry.json")["repos"]).toBeDefined();
    expect(existsSync(join(dir, "settings.schema.json"))).toBe(true);
    expect(h.notices()).toEqual([["Connected to Acme/registry: 3 repos in 2 domains under the acme umbrella. Run /reload to give the agent the registry.", "info"]]);
    expect([...h.tools.keys()]).toEqual([]);
  });

  it.each([
    ["a page address", "https://github.com/Acme/registry"],
    ["a clone address with .git", "https://github.com/Acme/registry.git"],
    ["an ssh address", "git@github.com:Acme/registry.git"],
    ["an address with a trailing slash and spaces", "  https://github.com/Acme/registry/  "],
  ])("accepts %s and keeps only owner/name", async (_name, typed) => {
    const h = harness();
    typing(h, typed);
    await h.run();

    expect(h.input).toHaveBeenCalledTimes(1);
    expect(readJson("settings.json")["registry"]).toBe("Acme/registry");
    expect(h.urls.every((url) => url.includes("/repos/Acme/registry"))).toBe(true);
    expect(h.notices()).toEqual([["Connected to Acme/registry: 3 repos in 2 domains under the acme umbrella. Run /reload to give the agent the registry.", "info"]]);
  });

  it("re-asks once on an address with more path than the repo, then stops and writes nothing", async () => {
    const h = harness();
    typing(h, "https://github.com/Acme/registry/tree/main", "https://github.com/Acme");
    await h.run();
    expect(h.input).toHaveBeenCalledTimes(2);
    expect(h.input.mock.calls[1]![0]).toContain("GitHub address");
    expect(h.notices()).toEqual([[expect.stringContaining("GitHub address"), "error"]]);
    expect(h.urls).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });

  it("re-asks once on a bad name, then stops with an error and writes nothing", async () => {
    const h = harness();
    typing(h, "not a repo", "also/bad/name");
    await h.run();
    expect(h.input).toHaveBeenCalledTimes(2);
    expect(h.notices()).toEqual([[expect.stringContaining("owner/name"), "error"]]);
    expect(h.urls).toEqual([]);
    expect(existsSync(dir)).toBe(false);

    const again = harness();
    typing(again, "bad", " Acme/registry ");
    await again.run();
    expect(readJson("settings.json")["registry"]).toBe("Acme/registry");
  });

  it("writes nothing to settings when the first copy cannot be fetched or is invalid", async () => {
    for (const server of [{ content: SMALL, fail: true }, { content: "{ not a registry" }]) {
      const h = harness(server);
      typing(h, "Acme/registry");
      await h.run();
      expect(existsSync(join(dir, "settings.json"))).toBe(false);
      expect(existsSync(join(dir, "registry.json"))).toBe(false);
      expect(h.notices()).toEqual([[expect.stringMatching(/^Couldn't connect Acme\/registry \(.+\)\. Nothing was changed\.$/), "error"]]);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
    }
  });

  it("connects, then says so in one more error line when the schema copy cannot be written", async () => {
    seed({});
    mkdirSync(join(dir, "settings.schema.json"));
    const h = harness();
    typing(h, "Acme/registry");
    await h.run();

    expect(readJson("settings.json")["registry"]).toBe("Acme/registry");
    expect(h.notices()).toEqual([
      [expect.stringContaining("Connected to Acme/registry"), "info"],
      [expect.stringContaining("settings.schema.json could not be written"), "error"],
    ]);
  });

  it("does nothing when the person cancels", async () => {
    const h = harness();
    await h.run();
    expect(h.notices()).toEqual([]);
    expect(h.urls).toEqual([]);
  });
});

describe("status", () => {
  const connected = {
    settings: { registry: "Acme/registry" },
    copy: SMALL,
    sync: { publishedCommit: SHA, fetchedAt: "2026-12-07T10:00:00.000Z", lastRefresh: { at: "2026-12-07T10:00:00.000Z", ok: true } },
  };

  it("adds the personal counts, the other-registry count and the hidden count when they apply", async () => {
    const entry = (name: string, extra: Record<string, unknown> = {}) => ({
      remote: `https://github.com/me/${name}`,
      github: `me/${name}`,
      default_branch: "main",
      description: name,
      domain: "payments",
      ...extra,
    });
    const pending = (registry: string) => ({ state: "pending", number: 7, url: `https://github.com/${registry}/pull/7`, opened_at: "2026-12-08T00:00:00Z" });
    seed({ ...connected, bindings: { bindings: {} } });
    writeFileSync(
      join(dir, "registry.personal.json"),
      json({
        version: 1,
        repos: {
          plain: entry("plain"),
          here: entry("here", { promotion: pending("Acme/registry") }),
          there: entry("there", { promotion: pending("Other/registry") }),
          web: entry("web"),
        },
      }),
    );
    const h = harness();
    h.select.mockResolvedValueOnce("Close");
    await h.run();
    const lines = titleOf(h).split("\n");
    expect(lines).toContain("4 personal entries (1 waiting on pull requests)");
    expect(lines).toContain("1 waiting on pull requests in another registry");
    expect(lines).toContain("1 personal entry hidden by shared ones");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
  });

  it("shows no personal lines without personal entries", async () => {
    seed({ ...connected, bindings: { bindings: {} } });
    const h = harness();
    h.select.mockResolvedValueOnce("Close");
    await h.run();
    expect(titleOf(h)).not.toContain("personal");
  });

  it("shows five short lines with the registry, counts, copy date and source", async () => {
    seed({ ...connected, bindings: { bindings: { "pay-api": { path: "/x", boundAt: "2026-12-01T00:00:00Z" } } } });
    const h = harness();
    h.select.mockResolvedValueOnce("Close");
    await h.run();
    const title = titleOf(h);
    const lines = title.split("\n");
    expect(lines).toHaveLength(5);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
    expect(lines[0]).toContain("Acme/registry");
    expect(lines[1]).toContain("3 repos in 2 domains");
    expect(lines[2]).toContain("2026-12-06");
    expect(lines[2]).toContain("0123456");
    expect(lines[3]).toMatch(/^Last refresh: worked at \d\d:\d\d$/);
    expect(lines[4]).toBe("1 repo bound on this machine");
    expect(h.select.mock.calls[0]![1]).toEqual(["Refresh now", "Change registry", "Set up repos", "Bind a repo", "Close"]);
    expect(h.urls).toEqual([]);
  });

  it("says repo setup is not done while no bindings file exists, and counts bound repos once it does", async () => {
    seed(connected);
    const before = harness();
    before.select.mockResolvedValueOnce("Close");
    await before.run();
    expect(titleOf(before).split("\n")[4]).toBe("Repo setup not done: no repos bound on this machine");

    // An empty file is a person who has bound something and removed it: setup happened, so it is a count.
    writeFileSync(join(dir, "registry.local.json"), json({ bindings: {} }));
    const after = harness();
    after.select.mockResolvedValueOnce("Close");
    await after.run();
    expect(titleOf(after).split("\n")[4]).toBe("0 repos bound on this machine");
  });

  it("counts the folder an add recorded, so one add ends 'repo setup not done'", async () => {
    seed(connected);
    const folder = makeGitRepo(join(root, "code", "new-thing"), { origin: "https://github.com/me/new-thing" });
    const h = harness();
    await h.emit("session_start", { reason: "reload" });
    h.select.mockResolvedValueOnce("Keep it personal (this machine only)");
    const write = h.tools.get("repo_registry_write") as { execute(...args: unknown[]): Promise<{ content: Array<{ text: string }> }> };
    const result = await write.execute("id", { action: "add", domain: "payments", description: "A new thing" }, undefined, undefined, { hasUI: true, ui: h.ctx.ui, cwd: folder });
    expect(result.content[0]!.text).toContain("is recorded as where");
    expect(readJson("registry.local.json")).toEqual({ bindings: { "new-thing": { path: folder, boundAt: "2026-12-08T10:00:00.000Z" } } });

    h.select.mockReset().mockResolvedValueOnce("Close");
    await h.run();
    expect(titleOf(h).split("\n").at(-1)).toBe("1 repo bound on this machine");
  });

  describe("set up repos", () => {
    it("says guided setup is not built yet and does nothing else", async () => {
      seed(connected);
      const h = harness();
      h.select.mockResolvedValueOnce("Set up repos");
      await h.run();
      expect(h.notices()).toEqual([
        [
          "Guided repo setup is not built yet. For now, tell the agent the folder where a repo lives and it will offer to bind it, or ask it to clone the repo.",
          "info",
        ],
      ]);
      expect(h.select).toHaveBeenCalledOnce();
      expect(h.input).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.urls).toEqual([]);
      expect(h.clones).toEqual([]);
      expect(existsSync(join(dir, "registry.local.json"))).toBe(false);
    });
  });

  it("says why there is no copy, and what the last refresh did", async () => {
    seed({ settings: { registry: "Acme/registry" } });
    const h = harness();
    await h.run();
    expect(titleOf(h).split("\n")).toEqual([
      "Repo registry: Acme/registry",
      "No copy yet",
      "Last refresh: not run yet",
      "Repo setup not done: no repos bound on this machine",
    ]);

    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    seed({ ...connected, sync: { lastRefresh: { at: "2026-12-07T10:00:00.000Z", ok: false, problem: "not-found" } } });
    const failed = harness();
    await failed.run();
    const lines = titleOf(failed).split("\n");
    expect(lines[3]).toMatch(/^Last refresh: failed: registry repo not found/);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
  });

  it("refreshes now and always says what happened", async () => {
    seed(connected);
    const server: { content: string; fail?: boolean; commit?: string } = { content: SMALL };
    const h = harness(server);
    h.select.mockResolvedValue("Refresh now");
    await h.run();
    expect(h.notices()).toEqual([["Repo registry is up to date.", "info"]]);

    server.commit = "b".repeat(40);
    server.content = BIGGER;
    await h.run();
    expect(h.notices()[1]![1]).toBe("info");
    expect(h.notices()[1]![0]).toMatch(/^Repo registry updated/);
    expect(readJson("registry.sync.json")["publishedCommit"]).toBe("b".repeat(40));

    server.fail = true;
    await h.run();
    expect(h.notices()[2]).toEqual([expect.stringMatching(/^Repo registry refresh failed \(couldn't reach GitHub\); using the copy from /), "error"]);

    h.select.mockResolvedValue("Close");
    await h.run();
    const last = String(h.select.mock.calls.at(-1)![0]).split("\n");
    expect(last[1]).toContain("4 repos in 1 domain");
    expect(last[3]).toBe("Last refresh: failed: couldn't reach GitHub");
  });

  it("reports an updated refresh even when success notices are off", async () => {
    seed({ ...connected, settings: { registry: "Acme/registry", syncSuccessNotice: "off" } });
    const h = harness({ content: BIGGER, commit: "c".repeat(40) });
    h.select.mockResolvedValue("Refresh now");
    await h.run();
    expect(h.notices()).toEqual([["Repo registry updated", "info"]]);
  });

  describe("change registry", () => {
    it("switches after fetching the new copy, keeps the bindings and says to reload", async () => {
      const bindings = { bindings: { "pay-api": { path: "/x", boundAt: "2026-12-01T00:00:00Z" } } };
      seed({ ...connected, bindings });
      const h = harness({ content: BIGGER, commit: "d".repeat(40) });
      h.select.mockResolvedValueOnce("Change registry");
      typing(h, "Other/reg");
      await h.run();
      expect(h.input).toHaveBeenCalledWith("Repo registry on GitHub (owner/name, or its address)", "Acme/registry");
      expect(readJson("settings.json")["registry"]).toBe("Other/reg");
      expect(readJson("registry.json")["repos"]).toHaveProperty("umbrella-0-domain-0-repo-3");
      expect(readJson("registry.sync.json")["publishedCommit"]).toBe("d".repeat(40));
      expect(readJson("registry.local.json")).toEqual(bindings);
      expect(h.notices()).toEqual([[expect.stringMatching(/^Connected to Other\/reg: 4 repos in 1 domain under the umbrella-0 umbrella\. Run \/reload/), "info"]]);
    });

    it("keeps a pending personal entry opened on the old registry, even when the new copy has its repo", async () => {
      seed(connected);
      const promotion = { state: "pending", number: 7, url: "https://github.com/Acme/registry/pull/7", opened_at: "2026-12-08T00:00:00Z" };
      const entry = {
        remote: "https://github.com/Acme/umbrella-0-domain-0-repo-3",
        github: "Acme/umbrella-0-domain-0-repo-3",
        default_branch: "main",
        description: "Mine",
        domain: "umbrella-0-domain-0",
        promotion,
      };
      writeFileSync(join(dir, "registry.personal.json"), json({ version: 1, repos: { mine: entry } }));
      const h = harness({ content: BIGGER, commit: "d".repeat(40) });
      h.select.mockResolvedValueOnce("Change registry");
      typing(h, "Other/reg");
      await h.run();
      expect(readJson("settings.json")["registry"]).toBe("Other/reg");
      expect(Object.keys(readJson("registry.personal.json")["repos"] as object)).toEqual(["mine"]);
    });

    it("leaves settings, copy and sync state exactly as they were when the switch fails", async () => {
      seed(connected);
      const before = ["settings.json", "registry.json", "registry.sync.json"].map(read);
      const h = harness({ content: SMALL, fail: true });
      h.select.mockResolvedValueOnce("Change registry");
      typing(h, "Other/reg");
      await h.run();
      expect(["settings.json", "registry.json", "registry.sync.json"].map(read)).toEqual(before);
      expect(h.notices()).toEqual([
        [`Couldn't connect Other/reg (${refreshProblemWords("unreachable")}). Nothing was changed; still using Acme/registry.`, "error"],
      ]);
    });
  });

  describe("bind a repo", () => {
    it("binds an existing folder after the person confirms", async () => {
      seed(connected);
      const folder = makeGitRepo(join(root, "code", "pay-api"), { origin: REMOTE });
      const h = harness();
      h.select.mockResolvedValueOnce("Bind a repo").mockResolvedValueOnce("An existing folder");
      typing(h, "pay-api", folder);
      h.confirm.mockResolvedValueOnce(true);
      await h.run();
      expect(h.input.mock.calls.slice(0, 2)).toEqual([["Repo name"], ["Folder", h.cwd]]);
      expect(h.select.mock.calls[1]).toEqual(["Bind pay-api", ["An existing folder", "Clone it", "Cancel"]]);
      expect(h.confirm).toHaveBeenCalledOnce();
      expect(readJson("registry.local.json")).toEqual({ bindings: { "pay-api": { path: folder, boundAt: "2026-12-08T10:00:00.000Z" } } });
      expect(h.notices()).toEqual([[`Bound pay-api to "${folder}".`, "info"]]);
    });

    it("binds nothing when the person says no, and reports it as an error", async () => {
      seed(connected);
      const folder = makeGitRepo(join(root, "code", "pay-api"), { origin: REMOTE });
      const h = harness();
      h.select.mockResolvedValueOnce("Bind a repo").mockResolvedValueOnce("An existing folder");
      typing(h, "pay-api", folder);
      await h.run();
      expect(existsSync(join(dir, "registry.local.json"))).toBe(false);
      expect(h.notices()).toEqual([["The person declined; nothing was bound.", "error"]]);
    });

    it("clones after the person picks the folder", async () => {
      seed(connected);
      const h = harness();
      h.select.mockResolvedValueOnce("Bind a repo").mockResolvedValueOnce("Clone it").mockImplementationOnce(async (_title, options) => (options as string[])[0]);
      typing(h, "ledger");
      await h.run();
      expect(h.clones).toHaveLength(1);
      expect(readJson("registry.local.json")["bindings"]).toHaveProperty("ledger");
      expect(h.notices()[0]![1]).toBe("info");
    });

    it.each(["Cancel", undefined])("stops at %s", async (answer) => {
      seed(connected);
      const h = harness();
      h.select.mockResolvedValueOnce("Bind a repo").mockResolvedValueOnce(answer);
      typing(h, "pay-api");
      await h.run();
      expect(h.notices()).toEqual([]);
      expect(h.confirm).not.toHaveBeenCalled();
    });
  });

  describe("check pending pull requests", () => {
    const entry = (name: string, extra: Record<string, unknown> = {}) => ({
      remote: `https://github.com/me/${name}`,
      github: `me/${name}`,
      default_branch: "main",
      description: name,
      domain: "payments",
      ...extra,
    });
    const pending = (registry: string, number = 7) => ({ state: "pending", number, url: `https://github.com/${registry}/pull/${number}`, opened_at: "2026-12-08T00:00:00Z" });
    const seedPending = (): void => {
      seed({ ...connected, bindings: { bindings: {} } });
      writeFileSync(
        join(dir, "registry.personal.json"),
        json({ version: 1, repos: { here: entry("here", { promotion: pending("Acme/registry") }), there: entry("there", { promotion: pending("Other/registry") }), plain: entry("plain") } }),
      );
    };
    const RUNS = {
      passed: { name: "validate", status: "completed", conclusion: "success" },
      pending: { name: "validate", status: "in_progress", conclusion: null },
      failed: { name: "validate", status: "completed", conclusion: "failure" },
    };
    const pullApi = (state: "open" | "closed", merged: boolean, checks: keyof typeof RUNS = "passed") => (url: string): unknown => {
      if (url.endsWith("/repos/Acme/registry/pulls/7")) return { number: 7, state, merged, head: { sha: SHA }, base: { ref: "main" } };
      if (url.includes(`/commits/${SHA}/check-runs`)) return { total_count: 1, check_runs: [RUNS[checks]] };
      return undefined;
    };
    const personalFile = (): { repos: Record<string, { promotion?: { url: string } }> } => readJson("registry.personal.json") as never;
    const asked = (h: ReturnType<typeof harness>, n: number): string[] => h.select.mock.calls[n]![1] as string[];

    it("adds the action only while a pull request waits in the connected registry", async () => {
      seed({ ...connected, bindings: { bindings: {} } });
      writeFileSync(join(dir, "registry.personal.json"), json({ version: 1, repos: { there: entry("there", { promotion: pending("Other/registry") }) } }));
      const none = harness();
      none.select.mockResolvedValueOnce("Close");
      await none.run();
      expect(asked(none, 0)).not.toContain("Check pending pull requests");

      seedPending();
      const some = harness();
      some.select.mockResolvedValueOnce("Close");
      await some.run();
      expect(asked(some, 0)).toEqual(["Refresh now", "Change registry", "Set up repos", "Bind a repo", "Check pending pull requests", "Close"]);
    });

    it("lists the pull requests with their entries and Back, checks the chosen one without asking again, and drops a closed one", async () => {
      seedPending();
      const h = harness({ content: SMALL, api: pullApi("closed", false) }, { GH_TOKEN: "test-token" });
      h.select.mockResolvedValueOnce("Check pending pull requests").mockResolvedValueOnce("#7 here").mockResolvedValueOnce("Drop it");
      await h.run();

      expect(asked(h, 1)).toEqual(["#7 here", "Back"]);
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.urls.filter((url) => url.includes("/pulls/7"))).toHaveLength(1);
      expect(String(h.select.mock.calls[2]![0])).toContain("#7");
      expect(asked(h, 2)).toEqual(["Keep it personal", "Drop it", "Decide later"]);
      const repos = personalFile().repos;
      expect(Object.keys(repos).sort()).toEqual(["plain", "there"]);
      expect(repos["there"]?.promotion?.url).toBe("https://github.com/Other/registry/pull/7");
      expect(h.notices()).toEqual([[expect.stringContaining("https://github.com/Acme/registry/pull/7"), "info"]]);
    });

    it.each<["passed" | "pending" | "failed", RegExp]>([
      ["passed", /^Pull request #7 is open and its checks passed \(1\)\. If you own its files, ask the agent to merge it, or merge it on GitHub\. https:\/\/github\.com\/Acme\/registry\/pull\/7$/],
      ["pending", /^Pull request #7 is open and its checks are still running \(1 so far\)\. https:\/\/github\.com\/Acme\/registry\/pull\/7$/],
      ["failed", /^Pull request #7 is open, but these checks failed: validate\. https:\/\/github\.com\/Acme\/registry\/pull\/7$/],
    ])("tells the person in plain words that an open pull request's checks %s", async (checks, words) => {
      seedPending();
      const h = harness({ content: SMALL, api: pullApi("open", false, checks) }, { GH_TOKEN: "test-token" });
      h.select.mockResolvedValueOnce("Check pending pull requests").mockResolvedValueOnce("#7 here");
      await h.run();
      expect(h.notices()).toEqual([[expect.stringMatching(words), "info"]]);
      expect(personalFile().repos["here"]?.promotion?.url).toBe("https://github.com/Acme/registry/pull/7");
    });

    it("offers every pending pull request, not just the first few", async () => {
      seed({ ...connected, bindings: { bindings: {} } });
      const repos = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`r${i}`, entry(`r${i}`, { promotion: pending("Acme/registry", i + 1) })]));
      writeFileSync(join(dir, "registry.personal.json"), json({ version: 1, repos }));
      const h = harness();
      h.select.mockResolvedValueOnce("Check pending pull requests").mockResolvedValueOnce("Back");
      await h.run();
      expect(asked(h, 1)).toHaveLength(15);
      expect(asked(h, 1).at(-1)).toBe("Back");
      expect(h.urls.filter((url) => url.includes("/pulls/"))).toEqual([]);
    });

    it.each(["Back", undefined])("checks nothing when the person picks %s", async (pick) => {
      seedPending();
      const h = harness({ content: SMALL, api: pullApi("open", false) }, { GH_TOKEN: "test-token" });
      h.select.mockResolvedValueOnce("Check pending pull requests").mockResolvedValueOnce(pick);
      await h.run();
      expect(h.urls.filter((url) => url.includes("/pulls/"))).toEqual([]);
      expect(h.notices()).toEqual([]);
    });

    it("runs its check under the write lock, behind a tool call that already holds it", async () => {
      seedPending();
      const h = harness({ content: SMALL, api: pullApi("open", false) }, { GH_TOKEN: "test-token" });
      await h.emit("session_start", { reason: "reload" });
      const writeTool = h.tools.get("repo_registry_write") as { execute(...args: unknown[]): Promise<unknown> };

      let release: (answer: boolean) => void = () => {};
      h.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (release = resolve)));
      const toolCall = writeTool.execute("id", { action: "check", pr: 7 }, undefined, undefined, h.ctx);
      await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));

      h.select.mockResolvedValueOnce("Check pending pull requests").mockResolvedValueOnce("#7 here");
      const command = h.run();
      await vi.waitFor(() => expect(h.select).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.urls.filter((url) => url.includes("/pulls/7"))).toEqual([]);

      release(false);
      await toolCall;
      await command;
      expect(h.urls.filter((url) => url.includes("/pulls/7"))).toHaveLength(1);
    });
  });

  it("survives a context that has gone stale", async () => {
    seed(connected);
    const h = harness();
    h.select.mockResolvedValueOnce("Refresh now");
    h.notify.mockImplementation(() => {
      throw new Error("stale");
    });
    await expect(h.run()).resolves.toBeUndefined();
  });
});

describe("without a UI", () => {
  it("does nothing", async () => {
    seed({ settings: { registry: "Acme/registry" }, copy: SMALL });
    const h = harness();
    const quiet = createFakePi({ mode: "print" });
    createRepoRegistryExtension({ product: PRODUCT, stateDir, env: {}, githubApi: "http://127.0.0.1:1", run: vi.fn() as never })(quiet.pi);
    const command = quiet.commands.get("repo-registry") as { handler(args: string, ctx: unknown): Promise<void> };
    await command.handler("", quiet.ctx);
    expect(quiet.select).not.toHaveBeenCalled();
    expect(h.urls).toEqual([]);
  });
});

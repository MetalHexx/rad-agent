import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Change } from "../../../src/registry/change.js";
import type { RepoFields } from "../../../src/registry/checks.js";
import { GITHUB_API, type FetchLike } from "../../../src/github/client.js";
import { openChange, prepareChange, type ProposeEnv } from "../../../src/registry/propose.js";
import { pullUrl } from "../../../src/registry/personal.js";
import { runCommand, type RunCommand, type RunOptions, type RunResult } from "../../../src/github/run.js";
import { registryFiles, type RegistryFiles } from "../../../src/registry/store.js";
import { PRODUCT } from "../../../src/product.js";
import { makeRegistrySource, type RegistrySource } from "../../support/registry-source.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

interface Call {
  file: string;
  args: string[];
  opts: RunOptions;
}

interface Request {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

const widget: RepoFields = {
  name: "widget",
  github: "Me/widget",
  remote: "https://github.com/Me/widget",
  defaultBranch: "main",
  description: "A widget",
};
const addWidget: Change = { kind: "add-repo", repo: { ...widget, domain: "payments" } };
const NOW = new Date("2026-12-09T07:40:42.034Z");

let temp: string;
let source: RegistrySource;
let files: RegistryFiles;
let calls: Call[];
let requests: Request[];
let pullOutcome: { status: number; body: string };
let access: { push: boolean };

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

const api: FetchLike = async (url, init) => {
  requests.push({ method: init.method ?? "GET", url, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
  const path = new URL(url).pathname;
  if (path === "/repos/example/registry") return json({ permissions: { push: access.push }, allow_squash_merge: true });
  if (path === "/user") return json({ login: "tester" });
  if (path === "/repos/example/registry/pulls") return new Response(pullOutcome.body, { status: pullOutcome.status });
  return json({ message: "Not Found" }, 404);
};

const run: RunCommand = (file, args, opts) => {
  calls.push({ file, args, opts });
  return runCommand(file, args, opts);
};

/** The person's own token comes from `gh auth token`, not their environment, so the only copy is the one we borrow. */
const scriptedToken =
  (inner: RunCommand): RunCommand =>
  async (file, args, opts) =>
    file === "gh" ? { code: 0, stdout: "test-token\n", stderr: "" } : inner(file, args, opts);

const env = (over: Partial<ProposeEnv> = {}): ProposeEnv => ({
  env: source.env,
  files,
  registry: source.registry,
  npm: source.npm,
  run,
  apiBase: GITHUB_API,
  fetch: api,
  now: NOW,
  ...over,
});

const later = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000);
const npmCalls = (): Call[] => calls.filter((call) => call.file === process.execPath);
const sh = (...args: string[]): string => spawnSync("git", args, { env: source.env, encoding: "utf8" }).stdout;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-propose-"));
  source = makeRegistrySource(join(temp, "registry"));
  files = registryFiles(join(temp, "state"));
  calls = [];
  requests = [];
  pullOutcome = { status: 201, body: JSON.stringify({ number: 7 }) };
  access = { push: true };
});
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));

const prepared = async (change: Change = addWidget, over: Partial<ProposeEnv> = {}) => {
  const result = await prepareChange(change, env(over));
  if (!result.ok) throw new Error(`${result.step}: ${result.text}`);
  return result.prepared;
};

describe("prepareChange and openChange against a registry", () => {
  it("clones, edits, installs, validates, regenerates the site, commits, and then pushes and opens the pull request", async () => {
    const ready = await prepared();
    expect(ready.branch).toBe(`${PRODUCT.command}/add-widget-20261209-074042`);
    expect(ready.files).toEqual(["registry/acme/payments.yml", "site/index.html"]);
    expect(ready.login).toBe("tester");
    expect(ready.ownership.ownsAll).toBe(true);
    expect(ready.plan.title).toBe("Add widget to payments");
    expect(readFileSync(join(files.source, "registry", "acme", "payments.yml"), "utf8")).toContain("widget:");
    expect(readFileSync(join(files.source, "site", "index.html"), "utf8")).toContain("registry/acme/payments.yml");
    expect(sh("-C", files.source, "log", "-1", "--format=%s").trim()).toBe("Add widget to payments");
    expect(sh("-C", files.source, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(ready.branch);
    expect(source.branches()).toEqual(["main"]);
    expect(existsSync(files.sourceScripts)).toBe(false);
    expect(existsSync(files.sourceLock)).toBe(true);

    const opened = await openChange(ready, env());
    expect(opened).toEqual({ ok: true, number: 7, url: pullUrl("example/registry", 7) });
    expect(source.branches().sort()).toEqual(["main", ready.branch]);
    expect(source.readAt(ready.branch, "registry/acme/payments.yml")).toContain("github: Me/widget");
    const pull = requests.find((request) => request.method === "POST")!;
    expect(JSON.parse(pull.body!)).toMatchObject({ title: "Add widget to payments", head: ready.branch, base: "main" });
    expect(JSON.parse(pull.body!).body).toContain("Add repo widget to domain payments");
    expect(existsSync(files.sourceLock)).toBe(false);
  });

  it("opens the pull request with a described body, and leaves the commit message as it was", async () => {
    const ready = await prepared();
    const opened = await openChange(ready, env());
    expect(opened.ok).toBe(true);
    const body = JSON.parse(requests.find((request) => request.method === "POST")!.body!).body as string;
    expect(body.split("\n").filter((line) => line.startsWith("## "))).toEqual(["## What changes", "## Entry", "## Review", "## Checked"]);
    expect(body).toContain("- Repo: `widget`");
    expect(body).toContain("- Files (2): `registry/acme/payments.yml`, `site/index.html`");
    expect(body).not.toContain("## Why");

    const commitBody = sh("-C", files.source, "log", "-1", "--format=%b").trim();
    expect(commitBody).toContain("Add repo widget to domain payments");
    expect(commitBody).toContain("Checked with the registry's npm run validate");
    expect(commitBody).not.toContain("## ");
  });

  it("puts the person's reason in the pull request, and only there", async () => {
    const ready = await prepared();
    expect((await openChange(ready, env(), "Needed by the payments team, see @octocat")).ok).toBe(true);
    const body = JSON.parse(requests.find((request) => request.method === "POST")!.body!).body as string;
    expect(body).toContain("## Why\n\nNeeded by the payments team, see @octocat\n");
    expect(sh("-C", files.source, "log", "-1", "--format=%B")).not.toContain("payments team");
  });

  it("keeps the borrowed token out of the registry scripts' environment, every command line and every text", async () => {
    const { GH_TOKEN: _, ...person } = source.env;
    const ready = await prepared(addWidget, { env: person, run: scriptedToken(run) });
    const opened = await openChange(ready, env({ env: person, run: scriptedToken(run) }));
    expect(opened.ok).toBe(true);
    expect(JSON.stringify(calls.map((call) => [call.file, call.args, call.opts.env]))).not.toContain("test-token");
    const scripts = calls.filter((call) => call.opts.cwd === files.source);
    expect(scripts.length).toBeGreaterThanOrEqual(3);
    expect(requests.every((request) => request.headers.Authorization === "Bearer test-token")).toBe(true);
    expect(JSON.stringify([ready.plan, ready.ownership, opened])).not.toContain("test-token");
  });

  it("starts the next change from a clean main after the first was declined, keeping node_modules", async () => {
    const first = await prepared();
    first.release();
    expect(existsSync(files.sourceLock)).toBe(false);
    const second = await prepared({ kind: "add-repo", repo: { ...widget, name: "gadget", github: "Me/gadget", remote: "https://github.com/Me/gadget", domain: "payments" } }, { now: later(5) });
    expect(second.files).toEqual(["registry/acme/payments.yml", "site/index.html"]);
    expect(readFileSync(join(files.source, "registry", "acme", "payments.yml"), "utf8")).not.toContain("widget:");
    expect(sh("-C", files.source, "log", "-1", "--format=%s").trim()).toBe(second.plan.title);
    expect(sh("-C", files.source, "rev-list", "--count", "origin/main..HEAD").trim()).toBe("1");
    expect(existsSync(join(files.source, "node_modules"))).toBe(true);
    expect(npmCalls().filter((call) => call.args.includes("ci"))).toHaveLength(1);
    second.release();
  });

  it("picks up what others pushed to main since", async () => {
    (await prepared()).release();
    source.pushToMain({ "registry/acme/extra.yml": "repos: {}\n" });
    const next = await prepared(addWidget, { now: later(5) });
    expect(existsSync(join(files.source, "registry", "acme", "extra.yml"))).toBe(true);
    next.release();
  });

  it("fails at validate with the script's lines, pushes nothing and frees the lock", async () => {
    const result = await prepareChange({ kind: "add-repo", repo: { ...widget, domain: "payments", description: "make-validation-fail" } }, env());
    expect(result).toEqual({
      ok: false,
      step: "validate",
      text: "the registry's npm run validate failed",
      output: ["registry failed validation:", "- registry/acme/payments.yml: contains make-validation-fail"],
    });
    expect(source.branches()).toEqual(["main"]);
    expect(existsSync(files.sourceLock)).toBe(false);
    expect(existsSync(files.sourceScripts)).toBe(false);
    expect(requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("fails at commit, pushing nothing, when a script leaves a file the change didn't plan", async () => {
    source = makeRegistrySource(join(temp, "messy"), { siteWritesFile: "notes.txt" });
    const result = await prepareChange(addWidget, env());
    expect(result).toEqual({ ok: false, step: "commit", text: "notes.txt changed but isn't part of this change; nothing was committed" });
    expect(sh("-C", files.source, "rev-list", "--count", "origin/main..HEAD").trim()).toBe("0");
    expect(source.branches()).toEqual(["main"]);
    expect(requests.some((request) => request.method === "POST")).toBe(false);
    expect(existsSync(files.sourceLock)).toBe(false);
  });

  it("removes a repo from every file that mentions it and commits exactly those files and the site", async () => {
    const ready = await prepared({ kind: "remove-repo", name: "pay-api" });
    expect(ready.files).toEqual(["registry/acme/payments.yml", "registry/acme/storefront.yml", "site/index.html"]);
    const storefront = readFileSync(join(files.source, "registry", "acme", "storefront.yml"), "utf8");
    expect(storefront).not.toContain("pay-api");
    expect(storefront).toContain("- web");
    expect(readFileSync(join(files.source, "registry", "acme", "payments.yml"), "utf8")).not.toContain("pay-api");
    ready.release();
  });

  it("fails at edit, before any script runs, when the change can't be made", async () => {
    const result = await prepareChange({ kind: "remove-repo", name: "no-such-repo" }, env());
    expect(result).toMatchObject({ ok: false, step: "edit" });
    expect(npmCalls()).toEqual([]);
    expect(existsSync(files.sourceLock)).toBe(false);
  });

  it("reports the owners to ask when the person doesn't own what changes", async () => {
    source = makeRegistrySource(join(temp, "other-registry"), { codeowners: "* @tester\nregistry/acme/ @acme/payments-team\n" });
    const ready = await prepared();
    expect(ready.ownership.ownsAll).toBe(false);
    expect(ready.ownership.reviewers).toEqual(["@acme/payments-team"]);
    expect(ready.ownership.unconfirmed).toEqual(["@acme/payments-team"]);
    ready.release();
  });

  describe("a script that tampers with the clone's git settings", () => {
    const FIXED = "process.exit(0);\n";
    for (const variant of ["and-pass", "and-fail"] as const) {
      it(`fails at clone, commits nothing, removes the clone and re-clones next time (${variant})`, async () => {
        source = makeRegistrySource(join(temp, "tampering"), { validateTouchesGitConfig: variant });
        const result = await prepareChange(addWidget, env());
        expect(result).toEqual({ ok: false, step: "clone", text: "the registry's scripts changed the clone's git settings; nothing was committed" });
        expect(existsSync(files.source)).toBe(false);
        expect(existsSync(files.sourceScripts)).toBe(false);
        expect(existsSync(files.sourceLock)).toBe(false);
        expect(source.branches()).toEqual(["main"]);
        expect(calls.some((call) => call.args.includes("commit"))).toBe(false);

        source.pushToMain({ "scripts/validate.mjs": FIXED });
        const next = await prepared(addWidget, { now: later(5) });
        expect(existsSync(join(files.source, ".git"))).toBe(true);
        next.release();
      });
    }
  });

  describe("the cross-process lock", () => {
    it("fails fast at clone while another change holds it, and works again once that is freed", async () => {
      const first = await prepared();
      const blocked = await prepareChange(addWidget, env({ now: later(5) }));
      expect(blocked).toEqual({
        ok: false,
        step: "clone",
        text: "another shared change is being prepared on this machine; try again when it finishes",
      });
      expect(existsSync(files.sourceLock)).toBe(true);
      first.release();
      first.release();
      (await prepared(addWidget, { now: later(10) })).release();
    });

    it("takes over a lock whose process is gone", async () => {
      const gone = spawnSync(process.execPath, ["-e", ""]).pid;
      mkdirSync(files.dir, { recursive: true });
      writeFileSync(files.sourceLock, JSON.stringify({ pid: gone, at: NOW.toISOString() }));
      (await prepared()).release();
    });

    it("is freed by openChange, success or not", async () => {
      const ready = await prepared();
      pullOutcome = { status: 422, body: JSON.stringify({ message: "Validation Failed" }) };
      const opened = await openChange(ready, env());
      expect(opened).toMatchObject({ ok: false, step: "pull-request" });
      expect(existsSync(files.sourceLock)).toBe(false);
    });
  });

  describe("openChange", () => {
    it("names the pushed branch when only the pull request fails, and what to do before why", async () => {
      const ready = await prepared();
      pullOutcome = { status: 401, body: JSON.stringify({ message: "Bad credentials" }) };
      const opened = await openChange(ready, env());
      if (opened.ok) throw new Error("expected a failure");
      expect(opened.text).toBe(
        `the branch ${ready.branch} was pushed to example/registry, but the pull request couldn't be opened; open one from that branch by hand. Why it failed: GitHub didn't accept your sign-in. Run "gh auth login" in a terminal, then try again`,
      );
      expect(source.branches()).toContain(ready.branch);
    });

    it("opens nothing when the push fails", async () => {
      const ready = await prepared();
      rmSync(source.bare, { recursive: true, force: true, maxRetries: 3 });
      const opened = await openChange(ready, env());
      expect(opened).toMatchObject({ ok: false, step: "push" });
      expect(requests.some((request) => request.method === "POST")).toBe(false);
      expect(existsSync(files.sourceLock)).toBe(false);
    });
  });
});

describe("the preflight", () => {
  const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
  const no: RunResult = { code: 1, stdout: "", stderr: "" };

  /** A `RunCommand` that never reaches a real process; `git` answers by its first arguments. */
  const scripted = (answer: (args: string[]) => RunResult): RunCommand => async (file, args) => {
    calls.push({ file, args, opts: { cwd: "", timeoutMs: 0 } });
    return file === "git" ? answer(args) : no;
  };
  const withToken = { ...process.env, GH_TOKEN: "test-token" };
  const identity = (args: string[]): RunResult => (args[0] === "--version" ? ok("git version 2.46.0") : args[0] === "config" ? ok("Someone") : no);

  const failure = async (o: Partial<ProposeEnv>) => {
    const result = await prepareChange(addWidget, env({ env: withToken, ...o }));
    if (result.ok) throw new Error("expected a failure");
    expect(existsSync(files.source)).toBe(false);
    expect(existsSync(files.sourceLock)).toBe(false);
    return result;
  };

  it("fails at git when git is missing", async () => {
    const result = await failure({ run: async () => ({ code: null, stdout: "", stderr: "", missing: true }) });
    expect(result).toEqual({ ok: false, step: "git", text: "git isn't installed; shared changes need git" });
  });

  it("fails at identity when git has no name or no email", async () => {
    for (const missing of ["user.name", "user.email"]) {
      const result = await failure({ run: scripted((args) => (args[2] === missing ? no : identity(args))) });
      expect(result).toEqual({ ok: false, step: "identity", text: "git needs your name and email; set user.name and user.email" });
    }
  });

  it("fails at sign-in when no token can be found", async () => {
    const result = await failure({ env: {}, run: scripted(identity) });
    expect(result).toEqual({ ok: false, step: "sign-in", text: "sign in to GitHub first: set GH_TOKEN or run gh auth login" });
    expect(requests).toEqual([]);
  });

  it("fails at access when the person can't push", async () => {
    access = { push: false };
    const result = await failure({ run: scripted(identity) });
    expect(result).toEqual({
      ok: false,
      step: "access",
      text: "you can't push to example/registry; ask its owner for access, or keep the entry personal",
    });
    expect(calls.some((call) => call.args.includes("clone"))).toBe(false);
  });

  it("fails at access, in fixed words, when GitHub can't be asked", async () => {
    const result = await failure({
      run: scripted(identity),
      fetch: async () => {
        throw new Error("network down <secret>");
      },
    });
    expect(result).toEqual({ ok: false, step: "access", text: "couldn't check your access to example/registry: couldn't reach GitHub" });
  });

  it("fails at sign-in when GitHub refuses the token", async () => {
    const result = await failure({ run: scripted(identity), fetch: async () => json({ message: "Bad credentials" }, 401) });
    expect(result).toMatchObject({ ok: false, step: "sign-in" });
  });
});

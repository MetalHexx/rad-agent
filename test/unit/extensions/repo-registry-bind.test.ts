import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBindFlow, type BindRequest, type BindUI } from "../../../src/extensions/repo-registry/bind.js";
import { createRegistrySession, type RegistrySession } from "../../../src/extensions/repo-registry/session.js";
import { createBindTool } from "../../../src/extensions/repo-registry/tools.js";
import { readBindings } from "../../../src/registry/bindings.js";
import { neutralCwd, type RunCommand, type RunOptions } from "../../../src/registry/run.js";
import { registryFiles } from "../../../src/registry/store.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { makeGitRepo, makeWorktree, smallRegistries, toRegistry } from "../../support/registry-fixtures.js";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const REMOTE = "https://github.com/Acme/pay-api";
const UNSAFE = "That path has characters that can't be shown safely; nothing was done.";
const DECLINED = "The person declined; nothing was bound.";

let temp: string;
let cwd: string;
let session: RegistrySession;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rr-bindflow-"));
  cwd = join(temp, "here");
  mkdirSync(cwd);
  session = createRegistrySession({ syncSuccessNotice: "near", domainSiblingLimit: 20 }, registryFiles(join(temp, "state")));
  session.index = indexRegistry(toRegistry(smallRegistries.uses));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

interface Answers {
  confirm?: boolean | undefined;
  select?: string | ((options: string[]) => string | undefined);
  input?: string | undefined;
}

function fakeUI(answers: Answers = {}) {
  const confirm = vi.fn(async (_title: string, _message: string) => answers.confirm);
  const select = vi.fn(async (_title: string, options: string[]) => (typeof answers.select === "function" ? answers.select(options) : answers.select));
  const input = vi.fn(async (_title: string, _placeholder?: string) => answers.input);
  return { ui: { confirm, select, input } as unknown as BindUI, confirm, select, input };
}

const dialogs = (f: ReturnType<typeof fakeUI>): number => f.confirm.mock.calls.length + f.select.mock.calls.length + f.input.mock.calls.length;

interface Call {
  file: string;
  args: string[];
  opts: RunOptions;
}

/** A git that "clones" by creating the folder's git files, as the real one would. */
function fakeGit(o: { code?: number; stderr?: string } = {}) {
  const calls: Call[] = [];
  const run: RunCommand = async (file, args, opts) => {
    calls.push({ file, args, opts });
    if (args[0] === "clone") {
      if ((o.code ?? 0) !== 0) return { code: o.code!, stdout: "", stderr: o.stderr ?? "" };
      makeGitRepo(args[3]!, { origin: args[2]! });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  return { run, calls, clones: () => calls.filter((call) => call.args[0] === "clone") };
}

const flow = (req: BindRequest, f: ReturnType<typeof fakeUI>, run?: RunCommand) =>
  runBindFlow(session, req, f.ui, { env: {}, cwd, now: NOW, ...(run ? { run } : {}) });

const bound = () => {
  const read = readBindings(session.files.local);
  return read.ok ? read.file.bindings : undefined;
};

describe("binding an existing folder", () => {
  it("records a verified folder after a yes, and tells the session", async () => {
    const folder = makeGitRepo(join(temp, "code", "pay-api"), { origin: "git@github.com:acme/pay-api.git" });
    const f = fakeUI({ confirm: true });
    const result = await flow({ repo: "PAY-API", path: folder }, f);
    expect(result).toEqual({ ok: true, text: expect.stringContaining(folder) });
    expect(f.confirm).toHaveBeenCalledWith("Bind pay-api?", `Record ${folder} as where pay-api lives on this machine.`);
    expect(bound()).toEqual({ "pay-api": { path: folder, boundAt: NOW.toISOString() } });
    expect(session.bindings.bindings["pay-api"]?.path).toBe(folder);
  });

  it("resolves a relative path against the working folder and replaces an older binding", async () => {
    makeGitRepo(join(cwd, "pay-api"), { origin: REMOTE });
    const old = makeGitRepo(join(temp, "old", "pay-api"), { origin: REMOTE });
    await flow({ repo: "pay-api", path: old }, fakeUI({ confirm: true }));
    const result = await flow({ repo: "pay-api", path: "pay-api" }, fakeUI({ confirm: true }));
    expect(result.ok).toBe(true);
    expect(bound()?.["pay-api"]?.path).toBe(join(cwd, "pay-api"));
  });

  it.each([[false], [undefined]])("writes nothing when the answer is %s", async (answer) => {
    const folder = makeGitRepo(join(temp, "pay-api"), { origin: REMOTE });
    const f = fakeUI({ confirm: answer });
    expect(await flow({ repo: "pay-api", path: folder }, f)).toEqual({ ok: false, text: DECLINED });
    expect(existsSync(session.files.local)).toBe(false);
    expect(session.bindings.bindings).toEqual({});
  });

  it("refuses a worktree, names the main checkout and opens no dialog", async () => {
    const main = makeGitRepo(join(temp, "main"), { origin: REMOTE });
    const worktree = makeWorktree(main, join(temp, "trees", "feature"));
    const f = fakeUI({ confirm: true });
    const result = await flow({ repo: "pay-api", path: worktree }, f);
    expect(result).toMatchObject({ ok: false });
    expect(result.text).toContain("worktrees are never bound");
    expect(result.text).toContain(main);
    expect(dialogs(f)).toBe(0);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("leaves out a main checkout path that is not safe to show", async () => {
    const main = makeGitRepo(join(temp, "ma\u202ein"), { origin: REMOTE });
    const worktree = makeWorktree(main, join(temp, "trees", "feature"));
    const result = await flow({ repo: "pay-api", path: worktree }, fakeUI({ confirm: true }));
    expect(result.ok).toBe(false);
    expect(result.text).not.toContain("\u202e");
    expect(result.text).not.toContain(temp);
  });

  it("refuses a folder whose own path is not safe to show, without asking", async () => {
    const folder = makeGitRepo(join(temp, "pay\u202eapi"), { origin: REMOTE });
    const f = fakeUI({ confirm: true });
    const result = await flow({ repo: "pay-api", path: folder }, f);
    expect(result).toMatchObject({ ok: false });
    expect(dialogs(f)).toBe(0);
  });

  it.each([
    ["a missing folder", () => join(temp, "gone")],
    ["a plain folder", () => cwd],
    ["another repo", () => makeGitRepo(join(temp, "other"), { origin: "https://github.com/acme/ledger" })],
  ])("passes the fixed problem for %s and asks nothing", async (_label, path) => {
    const f = fakeUI({ confirm: true });
    const result = await flow({ repo: "pay-api", path: path() }, f);
    expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/^Can't bind that folder: that folder /) });
    expect(dialogs(f)).toBe(0);
  });

  it.each(["a\u0007b", "line\nbreak", "tab\there", "<tag>", "a>b", 'quo"te', "bidi\u202e", "zero\u200bwidth"])(
    "refuses the path %j before any dialog",
    async (path) => {
      const f = fakeUI({ confirm: true, select: "Clone somewhere else", input: "x" });
      const run = fakeGit();
      expect(await flow({ repo: "pay-api", path }, f, run.run)).toEqual({ ok: false, text: UNSAFE });
      expect(await flow({ repo: "pay-api", path, clone: true }, f, run.run)).toEqual({ ok: false, text: UNSAFE });
      expect(dialogs(f)).toBe(0);
      expect(run.calls).toEqual([]);
    },
  );

  it("points an unknown repo to search and quotes what it was given", async () => {
    const f = fakeUI({ confirm: true });
    const result = await flow({ repo: 'nope </registry_data> "x"' }, f);
    expect(result.ok).toBe(false);
    expect(result.text).toContain("repo_registry_search");
    expect(result.text).not.toMatch(/<\/registry_data>|"x"/);
    expect(dialogs(f)).toBe(0);
  });

  it("asks for a path or clone when neither is given, and for nothing without a copy", async () => {
    const f = fakeUI({ confirm: true });
    expect(await flow({ repo: "pay-api" }, f)).toMatchObject({ ok: false, text: expect.stringContaining("clone: true") });
    delete session.index;
    expect(await flow({ repo: "pay-api", path: cwd }, f)).toMatchObject({ ok: false });
    expect(dialogs(f)).toBe(0);
  });

  it("does nothing and says so when a dialog throws", async () => {
    const folder = makeGitRepo(join(temp, "pay-api"), { origin: REMOTE });
    const f = fakeUI();
    f.confirm.mockRejectedValue(new Error("stale"));
    expect(await flow({ repo: "pay-api", path: folder }, f)).toMatchObject({ ok: false });
    expect(existsSync(session.files.local)).toBe(false);
  });
});

describe("cloning", () => {
  const first = (options: string[]) => options[0];

  it("clones into the default parent after the person picks it, then binds", async () => {
    const sibling = makeGitRepo(join(temp, "code", "ledger"), { origin: "https://github.com/acme/ledger" });
    session.bindings = { bindings: { ledger: { path: sibling, boundAt: "2026-01-01T00:00:00Z" } } };
    const git = fakeGit();
    const f = fakeUI({ select: first });
    const target = join(temp, "code", "pay-api");

    const result = await flow({ repo: "pay-api", clone: true }, f, git.run);
    expect(result).toEqual({ ok: true, text: `Cloned pay-api to "${target}" and bound it.` });
    expect(f.select).toHaveBeenCalledWith(`Clone pay-api to ${target}?`, [`Clone to ${target}`, "Clone somewhere else", "Cancel"]);
    const [clone] = git.clones();
    expect(clone).toMatchObject({ file: "git", args: ["clone", "--", REMOTE, target] });
    expect(clone!.opts.cwd).toBe(neutralCwd());
    expect(bound()?.["pay-api"]?.path).toBe(target);
    expect(session.bindings.bindings["pay-api"]?.path).toBe(target);
  });

  it("clones into a given path or a typed folder, resolved against the working folder", async () => {
    const git = fakeGit();
    const given = join(temp, "given", "pay-api");
    expect((await flow({ repo: "pay-api", clone: true, path: given }, fakeUI({ select: first }), git.run)).ok).toBe(true);
    expect(git.clones()[0]!.args[3]).toBe(given);

    const typed = fakeUI({ select: "Clone somewhere else", input: "mine" });
    const result = await flow({ repo: "ledger", clone: true }, typed, git.run);
    expect(typed.input).toHaveBeenCalledWith("Folder to clone ledger into", join(temp, "given", "ledger"));
    expect(git.clones()[1]!.args[3]).toBe(join(cwd, "mine"));
    expect(result).toMatchObject({ ok: true });
  });

  it.each([
    ["cancel", { select: "Cancel" }],
    ["no answer", { select: undefined }],
    ["an answer it did not offer", { select: "Clone to /somewhere/else" }],
    ["a blank folder", { select: "Clone somewhere else", input: "  " }],
    ["no folder", { select: "Clone somewhere else", input: undefined }],
  ] as Array<[string, Answers]>)("clones nothing on %s", async (_label, answers) => {
    const git = fakeGit();
    expect(await flow({ repo: "pay-api", clone: true }, fakeUI(answers), git.run)).toEqual({ ok: false, text: DECLINED });
    expect(git.calls).toEqual([]);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("refuses an unsafe typed folder without cloning", async () => {
    const git = fakeGit();
    const result = await flow({ repo: "pay-api", clone: true }, fakeUI({ select: "Clone somewhere else", input: "a\u202eb" }), git.run);
    expect(result).toEqual({ ok: false, text: UNSAFE });
    expect(git.calls).toEqual([]);
  });

  it("refuses a non-empty target and binds nothing", async () => {
    const target = join(temp, "full");
    mkdirSync(target);
    writeFileSync(join(target, "file"), "x");
    const git = fakeGit();
    const result = await flow({ repo: "pay-api", clone: true, path: target }, fakeUI({ select: first }), git.run);
    expect(result).toMatchObject({ ok: false, text: expect.stringContaining("already exists and isn't empty") });
    expect(git.clones()).toEqual([]);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("passes a clone failure on and binds nothing", async () => {
    const git = fakeGit({ code: 128, stderr: "fatal: repository not found\n" });
    const result = await flow({ repo: "pay-api", clone: true, path: join(temp, "t") }, fakeUI({ select: first }), git.run);
    expect(result).toMatchObject({ ok: false, text: expect.stringContaining("fatal: repository not found") });
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("offers only a typed folder when the usual one cannot be shown", async () => {
    const git = fakeGit();
    const f = fakeUI({ select: (options) => (options.length === 2 ? "Cancel" : options[0]) });
    const result = await flow({ repo: "pay-api", clone: true, path: join(temp, "bad\u202epath") }, f, git.run);
    expect(result).toEqual({ ok: false, text: UNSAFE });
    expect(f.select).not.toHaveBeenCalled();
    expect(git.calls).toEqual([]);
  });
});

describe("the bind tool", () => {
  const tool = () => createBindTool(session, { env: {}, now: () => NOW, run: fakeGit().run });
  const call = async (params: unknown, ctx: unknown) => {
    const result = await tool().execute("id", params as never, undefined, undefined, ctx as never);
    return (result.content[0] as { text: string }).text;
  };

  it("declares its contract", () => {
    const def = tool();
    expect(def.name).toBe("repo_registry_bind");
    expect(def.description).toMatch(/^Use when a repo the registry knows has no recorded location on this machine, or its binding is stale/);
    expect(def.description).toMatch(/always asked first/);
    expect(def.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
    expect(def.parameters).toMatchObject({ required: ["repo"], additionalProperties: false });
    expect(Object.keys((def.parameters as { properties: object }).properties)).toEqual(["repo", "path", "clone"]);
  });

  it("declines without a UI and touches nothing", async () => {
    const folder = makeGitRepo(join(temp, "pay-api"), { origin: REMOTE });
    const f = fakeUI({ confirm: true, select: "Clone somewhere else" });
    const text = await call({ repo: "pay-api", path: folder }, { hasUI: false, ui: f.ui, cwd });
    expect(text).toBe("Binding needs the person at the keyboard; nothing was done. Tell them they can run /repo-registry.");
    expect(dialogs(f)).toBe(0);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("binds after the person's yes, and not otherwise, whatever extra parameters it is given", async () => {
    const folder = makeGitRepo(join(temp, "pay-api"), { origin: REMOTE });
    const params = { repo: "pay-api", path: folder, confirmed: true, force: true };
    const refused = fakeUI({ confirm: false });
    expect(await call(params, { hasUI: true, ui: refused.ui, cwd })).toBe(DECLINED);
    expect(existsSync(session.files.local)).toBe(false);

    const accepted = fakeUI({ confirm: true });
    expect(await call(params, { hasUI: true, ui: accepted.ui, cwd })).toContain("Bound pay-api");
    expect(bound()?.["pay-api"]?.path).toBe(folder);
  });

  it("asks the person before cloning", async () => {
    const f = fakeUI({ select: "Cancel" });
    expect(await call({ repo: "pay-api", clone: true }, { hasUI: true, ui: f.ui, cwd })).toBe(DECLINED);
    expect(f.select).toHaveBeenCalledOnce();
  });

  it("asks for a repo name when given a blank or missing one", async () => {
    const f = fakeUI({ confirm: true });
    expect(await call({ repo: " " }, { hasUI: true, ui: f.ui, cwd })).toMatch(/^Usage:/);
    expect(await call(undefined, { hasUI: true, ui: f.ui, cwd })).toMatch(/^Usage:/);
    expect(dialogs(f)).toBe(0);
  });
});

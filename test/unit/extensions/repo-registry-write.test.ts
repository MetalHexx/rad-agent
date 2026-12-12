import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRegistrySession, rebuildIndex, type RegistrySession } from "../../../src/extensions/repo-registry/session.js";
import { createWriteTool } from "../../../src/extensions/repo-registry/tools.js";
import { runWriteFlow, type SharedPort, type WriteRequest, type WriteUI } from "../../../src/extensions/repo-registry/write.js";
import { readBindings } from "../../../src/registry/bindings.js";
import { readPersonal, writePersonal, type PersonalEntries } from "../../../src/registry/personal.js";
import { registryFiles } from "../../../src/registry/store.js";
import { HOSTILE, makeGitRepo, makeWorktree, smallRegistries, toRegistry, type RegistryDocument } from "../../support/registry-fixtures.js";

const KEEP = "Keep it personal (this machine only)";
const SHARE = "Share it (open a pull request)";
const PULL = "https://github.com/Acme/registry/pull/7";
const NOW = new Date("2026-12-12T08:00:00.000Z");
const PROMOTION = { state: "pending" as const, number: 7, url: PULL, openedAt: "2026-12-08T00:00:00.000Z" };

let temp: string;
let here: string;
let session: RegistrySession;
let fake: ReturnType<typeof fakePort>;

function documentWith(change: (doc: { repos: Record<string, { description: string }> }) => void): RegistryDocument {
  const doc = structuredClone(smallRegistries.uses) as unknown as { repos: Record<string, { description: string }> };
  change(doc);
  return doc as unknown as RegistryDocument;
}

function startSession(doc: RegistryDocument = smallRegistries.uses): void {
  session = createRegistrySession({ syncSuccessNotice: "near", domainSiblingLimit: 20, registry: "Acme/registry" }, registryFiles(join(temp, "state")));
  session.shared = toRegistry(doc);
  rebuildIndex(session);
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rr-write-"));
  here = makeGitRepo(join(temp, "new-thing"), { origin: "https://github.com/me/new-thing" });
  fake = fakePort();
  startSession();
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

interface Answers {
  confirm?: boolean | undefined;
  select?: string | undefined;
}

function fakeUI(answers: Answers = {}) {
  const confirm = vi.fn(async (_title: string, _message: string) => answers.confirm);
  const select = vi.fn(async (_title: string, _options: string[]) => answers.select);
  const input = vi.fn(async (_title: string, _placeholder?: string) => undefined);
  return { ui: { confirm, select, input } as unknown as WriteUI, confirm, select, input };
}
const dialogs = (f: ReturnType<typeof fakeUI>): number => f.confirm.mock.calls.length + f.select.mock.calls.length + f.input.mock.calls.length;

function fakePort() {
  const propose = vi.fn(async (_req: unknown, _ui: WriteUI) => "proposed");
  const check = vi.fn(async (pr: number) => `checked ${pr}`);
  const merge = vi.fn(async (pr: number) => `merged ${pr}`);
  return { port: { propose, check, merge } as unknown as SharedPort, propose, check, merge };
}

const run = (req: WriteRequest, f = fakeUI(), hasUI = true) => runWriteFlow(session, req, f.ui, { hasUI, cwd: here, port: fake.port, now: () => NOW });
const addNew = (extra: Partial<WriteRequest> = {}): WriteRequest => ({ action: "add", domain: "payments", description: "A new thing", ...extra });
const personalFile = () => {
  const read = readPersonal(session.files.personal);
  if (!read.ok) throw new Error(read.problem);
  return read.entries;
};
const seedPersonal = (entries: PersonalEntries): void => {
  writePersonal(session.files.personal, entries);
  session.personal = entries;
  rebuildIndex(session);
};
const mine = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  github: `me/${name}`,
  remote: `https://github.com/me/${name}`,
  defaultBranch: "main",
  description: `My ${name}`,
  domain: "payments",
  ...extra,
});
const labs = (extra: Record<string, unknown> = {}) => ({ name: "labs", umbrella: "acme", description: "Labs", ...extra });

describe("with no UI", () => {
  it("does nothing for any action and opens no dialog", async () => {
    const f = fakeUI({ confirm: true, select: KEEP });
    for (const action of ["add", "edit", "remove", "add_domain", "check"] as const) {
      expect(await run({ ...addNew(), action, repo: "pay-api", pr: 1 }, f, false)).toContain("at the keyboard");
    }
    expect(dialogs(f)).toBe(0);
    expect(existsSync(session.files.personal)).toBe(false);
  });

  it("says the registry is not available when there is no copy", async () => {
    delete session.index;
    session.unavailable = "no copy yet";
    expect(await run(addNew())).toContain("not available");
  });
});

describe("add", () => {
  it("writes a personal repo after Keep it personal, and the index marks it personal", async () => {
    const g = fakeUI({ select: KEEP });
    expect(await run(addNew(), g)).toContain("Added");
    expect(g.select).toHaveBeenCalledTimes(1);
    const [title, options] = g.select.mock.calls[0]!;
    expect(title).toContain("new-thing");
    expect(options).toEqual([KEEP, SHARE, "Cancel"]);
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["new-thing"]);
    expect(session.index?.repo("new-thing")?.personal).toEqual({});
    expect(session.index?.ownerDomain("new-thing")?.name).toBe("payments");
  });

  it.each([["Cancel"], [undefined], ["something else"]])("writes nothing when the select answers %s", async (choice) => {
    const f = fakeUI({ select: choice });
    expect(await run(addNew(), f)).toContain("declined");
    expect(existsSync(session.files.personal)).toBe(false);
  });

  it("replies with the draft and what is missing, and opens no dialog", async () => {
    const f = fakeUI({ select: KEEP });
    const answer = await run({ action: "add" }, f);
    expect(answer).toContain("new-thing");
    expect(answer).toContain("Still needed: domain, description.");
    expect(answer).toContain("add_domain");
    expect(dialogs(f)).toBe(0);
    expect(existsSync(session.files.personal)).toBe(false);
  });

  it("answers a folder that is not a repo with what to pass instead", async () => {
    const answer = await run(addNew({ path: temp }));
    expect(answer).toContain("default_branch");
    expect(answer).toContain("git repo");
  });

  it("refuses an unsafe path", async () => {
    expect(await run(addNew({ path: `${here}"` }))).toContain("can't be shown safely");
  });

  it("returns an over-500 description with the field, the rule and the fix, and no dialog", async () => {
    const f = fakeUI({ select: KEEP });
    const answer = await run(addNew({ description: "x".repeat(501) }), f);
    expect(answer).toMatch(/description: 501 characters, over Rad Agent's limit of 500\. Shorten it/);
    expect(dialogs(f)).toBe(0);
  });

  it("takes the name from a different github and never mixes in the folder's facts", async () => {
    const f = fakeUI({ select: KEEP });
    const missing = await run(addNew({ github: "Other/widget" }), f);
    expect(missing).toContain("Still needed: remote, default_branch.");
    expect(missing).toContain('"widget"');
    expect(missing).not.toContain("new-thing");
    expect(dialogs(f)).toBe(0);

    await run(addNew({ github: "Other/widget", remote: "https://github.com/Other/widget", defaultBranch: "trunk" }), f);
    expect(personalFile().repos).toEqual([expect.objectContaining({ name: "widget", github: "Other/widget", defaultBranch: "trunk" })]);
  });

  it("uses the folder's facts for the same github in another case, and lets passed fields win", async () => {
    const f = fakeUI({ select: KEEP });
    await run(addNew({ github: "ME/New-Thing", repo: "thing", defaultBranch: "dev" }), f);
    expect(personalFile().repos).toEqual([expect.objectContaining({ name: "thing", github: "me/new-thing", remote: "https://github.com/me/new-thing", defaultBranch: "dev" })]);
  });

  describe("the folder's casing", () => {
    let cased: string;
    beforeEach(() => {
      cased = makeGitRepo(join(temp, "cased-thing"), { origin: "https://github.com/MeOrg/Cased-Thing" });
    });

    it("keeps GitHub's casing when the agent passes the same repo in lowercase", async () => {
      const f = fakeUI({ select: KEEP });
      await run(addNew({ path: cased, github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" }), f);
      expect(personalFile().repos).toEqual([expect.objectContaining({ name: "cased-thing", github: "MeOrg/Cased-Thing", remote: "https://github.com/MeOrg/Cased-Thing" })]);
      expect(f.select.mock.calls[0]![0]).toContain("MeOrg/Cased-Thing");
    });

    it.each([
      ["a .git https origin", "https://github.com/MeOrg/Cased-Thing.git", "https://github.com/meorg/cased-thing", "https://github.com/MeOrg/Cased-Thing"],
      ["an ssh origin", "git@github.com:MeOrg/Cased-Thing.git", "https://github.com/meorg/cased-thing", "https://github.com/MeOrg/Cased-Thing"],
      ["an ssh remote from the agent", "https://github.com/MeOrg/Cased-Thing", "git@github.com:meorg/cased-thing.git", "git@github.com:MeOrg/Cased-Thing.git"],
    ])("recases the remote the agent rebuilt from the lowercase line, for %s", async (_name, origin, given, expected) => {
      const repo = makeGitRepo(join(temp, "origin-form"), { origin });
      await run(addNew({ path: repo, github: "meorg/cased-thing", remote: given }), fakeUI({ select: KEEP }));
      expect(personalFile().repos).toEqual([expect.objectContaining({ github: "MeOrg/Cased-Thing", remote: expected })]);
    });

    it("keeps GitHub's casing when the agent passes no github at all", async () => {
      await run(addNew({ path: cased }), fakeUI({ select: KEEP }));
      expect(personalFile().repos).toEqual([expect.objectContaining({ github: "MeOrg/Cased-Thing" })]);
    });

    it("keeps the agent's value for any other repo, whatever the folder says", async () => {
      await run(addNew({ path: cased, github: "other/Widget", remote: "https://github.com/other/Widget", defaultBranch: "trunk" }), fakeUI({ select: KEEP }));
      expect(personalFile().repos).toEqual([expect.objectContaining({ name: "widget", github: "other/Widget", remote: "https://github.com/other/Widget" })]);
    });

    it("keeps the agent's value when the folder is not a GitHub repo", async () => {
      await run(addNew({ path: temp, github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing", defaultBranch: "main" }), fakeUI({ select: KEEP }));
      expect(personalFile().repos).toEqual([expect.objectContaining({ github: "meorg/cased-thing" })]);
    });

    it("applies to an edit of github or remote, and to nothing else", async () => {
      seedPersonal({ repos: [mine("scratch")], domains: [] });
      const f = fakeUI({ confirm: true });
      await run({ action: "edit", repo: "scratch", path: cased, github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" }, f);
      expect(personalFile().repos[0]).toMatchObject({ github: "MeOrg/Cased-Thing", remote: "https://github.com/MeOrg/Cased-Thing" });
      expect(f.confirm.mock.calls[0]![1]).toContain("MeOrg/Cased-Thing");
    });

    it("keeps an entry's own casing when the agent, standing elsewhere, passes it in lowercase", async () => {
      seedPersonal({ repos: [mine("scratch", { github: "Me/Scratch", remote: "https://github.com/Me/Scratch" })], domains: [] });
      const f = fakeUI({ confirm: true });
      await run({ action: "edit", repo: "scratch", github: "me/scratch", remote: "https://github.com/me/scratch", description: "Better" }, f);
      expect(personalFile().repos[0]).toMatchObject({ github: "Me/Scratch", remote: "https://github.com/Me/Scratch", description: "Better" });
      expect(f.confirm.mock.calls[0]![1]).toContain("GitHub: Me/Scratch -> Me/Scratch");
    });

    it("lets an edit correct a lowercase entry when the agent gives the right capitals, or stands in the repo", async () => {
      seedPersonal({ repos: [mine("scratch", { github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" })], domains: [] });
      await run({ action: "edit", repo: "scratch", github: "MeOrg/Cased-Thing", remote: "https://github.com/MeOrg/Cased-Thing" }, fakeUI({ confirm: true }));
      expect(personalFile().repos[0]).toMatchObject({ github: "MeOrg/Cased-Thing", remote: "https://github.com/MeOrg/Cased-Thing" });

      seedPersonal({ repos: [mine("scratch", { github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" })], domains: [] });
      await run({ action: "edit", repo: "scratch", path: cased, github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" }, fakeUI({ confirm: true }));
      expect(personalFile().repos[0]).toMatchObject({ github: "MeOrg/Cased-Thing", remote: "https://github.com/MeOrg/Cased-Thing" });
    });

    it("leaves an edit alone when the repo is another one, or the path cannot be shown", async () => {
      seedPersonal({ repos: [mine("scratch")], domains: [] });
      await run({ action: "edit", repo: "scratch", path: cased, github: "other/Widget", remote: "https://github.com/other/Widget" }, fakeUI({ confirm: true }));
      expect(personalFile().repos[0]).toMatchObject({ github: "other/Widget", remote: "https://github.com/other/Widget" });
      await run({ action: "edit", repo: "scratch", path: `${cased}"`, github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" }, fakeUI({ confirm: true }));
      expect(personalFile().repos[0]).toMatchObject({ github: "meorg/cased-thing", remote: "https://github.com/meorg/cased-thing" });
    });

    it("never reads the folder for an edit that touches neither github nor remote", async () => {
      seedPersonal({ repos: [mine("scratch")], domains: [] });
      await run({ action: "edit", repo: "scratch", path: join(temp, "missing"), description: "Better" }, fakeUI({ confirm: true }));
      expect(personalFile().repos[0]).toMatchObject({ github: "me/scratch", description: "Better" });
    });
  });

  it("refuses to write over an unreadable personal file", async () => {
    mkdirSync(join(temp, "state"), { recursive: true });
    writeFileSync(session.files.personal, "{ nope");
    const answer = await run(addNew(), fakeUI({ select: KEEP }));
    expect(answer).toContain("Nothing was saved");
    expect(readFileSync(session.files.personal, "utf8")).toBe("{ nope");
  });

  it("offers Share it, and hands the draft over as consented", async () => {
    const { propose } = fake;
    const f = fakeUI({ select: SHARE });
    expect(await run(addNew(), f)).toBe("proposed");
    expect(f.select.mock.calls[0]![1]).toEqual([KEEP, SHARE, "Cancel"]);
    expect(propose).toHaveBeenCalledWith(expect.objectContaining({ kind: "add-repo", consented: true, draft: expect.objectContaining({ name: "new-thing", domain: "payments" }) }), f.ui);
    expect(existsSync(session.files.personal)).toBe(false);
  });

  it("offers no Share it into a personal domain waiting on a pull request, and says why", async () => {
    seedPersonal({ repos: [], domains: [labs({ promotion: PROMOTION })] });
    const f = fakeUI({ select: KEEP });
    await run(addNew({ domain: "labs" }), f);
    const [title, options] = f.select.mock.calls[0]!;
    expect(options).toEqual([KEEP, "Cancel"]);
    expect(title).toContain("pull request #7");
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["new-thing"]);
  });
});

describe("add: recording the folder in the same yes", () => {
  const folderLine = (f: ReturnType<typeof fakeUI>): string | undefined => f.select.mock.calls[0]![0].split("\n").find((line) => /^(Folder|No folder)/.test(line));
  const bound = () => {
    const read = readBindings(session.files.local);
    if (!read.ok) throw new Error(read.problem);
    return read.file.bindings;
  };

  it("shows the folder in the dialog, and records it when the entry is kept", async () => {
    const f = fakeUI({ select: KEEP });
    const answer = await run(addNew(), f);
    expect(folderLine(f)).toBe(`Folder: ${here} will be recorded as where new-thing lives on this machine once the entry is saved.`);
    expect(bound()).toEqual({ "new-thing": { path: here, boundAt: NOW.toISOString() } });
    expect(session.bindings.bindings["new-thing"]?.path).toBe(here);
    expect(answer).toContain(`The folder "${here}" is recorded as where "new-thing" lives on this machine.`);
    expect(f.select).toHaveBeenCalledTimes(1);
    expect(f.confirm).not.toHaveBeenCalled();
  });

  it.each([["Cancel"], [undefined], ["something else"]])("records nothing when the select answers %s", async (choice) => {
    await run(addNew(), fakeUI({ select: choice }));
    expect(existsSync(session.files.local)).toBe(false);
    expect(session.bindings.bindings).toEqual({});
  });

  it("records nothing with no UI, and nothing for a request that only asks what is missing", async () => {
    await run(addNew(), fakeUI({ select: KEEP }), false);
    await run({ action: "add" }, fakeUI({ select: KEEP }));
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("records nothing when the entry could not be saved", async () => {
    mkdirSync(join(temp, "state"), { recursive: true });
    writeFileSync(session.files.personal, "{ nope");
    const answer = await run(addNew(), fakeUI({ select: KEEP }));
    expect(answer).toContain("Nothing was saved");
    expect(answer).not.toContain("recorded");
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("keeps the entry and says no folder was recorded when the bindings file is unreadable, leaving it as it was", async () => {
    mkdirSync(join(temp, "state"), { recursive: true });
    writeFileSync(session.files.local, "{ my notes");
    const f = fakeUI({ select: KEEP });
    const answer = await run(addNew(), f);
    expect(folderLine(f)).toBe("No folder will be recorded: the bindings file can't be read.");
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["new-thing"]);
    expect(answer).toContain("Added");
    expect(answer).toContain("No folder was recorded");
    expect(answer).toContain("the bindings file can't be read");
    expect(readFileSync(session.files.local, "utf8")).toBe("{ my notes");
  });

  it("records the main checkout, not the worktree the person stands in, and the dialog says so", async () => {
    const worktree = makeWorktree(here, join(temp, "wt", "feature"));
    const f = fakeUI({ select: KEEP });
    await run(addNew({ path: worktree }), f);
    expect(folderLine(f)).toBe(`Folder: ${here} (the main checkout; you are in a worktree) will be recorded as where new-thing lives on this machine once the entry is saved.`);
    expect(bound()["new-thing"]?.path).toBe(here);
  });

  it("offers no folder for a repo that is not the folder's own, and records none", async () => {
    const f = fakeUI({ select: KEEP });
    await run(addNew({ github: "Other/widget", remote: "https://github.com/Other/widget", defaultBranch: "trunk" }), f);
    expect(folderLine(f)).toBeUndefined();
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["widget"]);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("says no folder will be recorded when its path can't be shown whole, and still keeps the entry", async () => {
    // Sized from the temp folder, so the path is 215 characters wherever it runs (over the 200 a path may be shown at, under Windows' 260), and over 200 anyway when the temp folder is already long.
    const long = makeGitRepo(join(temp, "x".repeat(Math.max(1, 215 - (temp.length + 1)))), { origin: "https://github.com/me/new-thing" });
    expect(long.length).toBeGreaterThan(200);
    const f = fakeUI({ select: KEEP });
    const answer = await runWriteFlow(session, addNew(), f.ui, { hasUI: true, cwd: long, port: fake.port, now: () => NOW });
    expect(folderLine(f)).toBe("No folder will be recorded: its path can't be shown safely.");
    expect(answer).toContain("No folder was recorded");
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["new-thing"]);
    expect(existsSync(session.files.local)).toBe(false);
  });

  it("replaces an older binding for the same name and keeps the others", async () => {
    mkdirSync(join(temp, "state"), { recursive: true });
    writeFileSync(
      session.files.local,
      JSON.stringify({ bindings: { "New-Thing": { path: join(temp, "old"), boundAt: "2026-01-01T00:00:00.000Z" }, ledger: { path: join(temp, "ledger"), boundAt: "2026-01-02T00:00:00.000Z" } } }),
    );
    const f = fakeUI({ select: KEEP });
    await run(addNew(), f);
    expect(folderLine(f)).toBe(`Folder: ${here} will be recorded as where new-thing lives on this machine once the entry is saved. It replaces the folder recorded for it now, ${join(temp, "old")}.`);
    expect(bound()).toEqual({ ledger: { path: join(temp, "ledger"), boundAt: "2026-01-02T00:00:00.000Z" }, "new-thing": { path: here, boundAt: NOW.toISOString() } });
  });

  describe("when it is shared", () => {
    const standIn = () => seedPersonal({ repos: [mine("new-thing", { promotion: PROMOTION })], domains: [] });

    it("records the folder once the pull request has opened and the stand-in is saved", async () => {
      fake.propose.mockImplementationOnce(async () => {
        standIn();
        return "Pull request #7: opened";
      });
      const f = fakeUI({ select: SHARE });
      const answer = await run(addNew(), f);
      expect(folderLine(f)).toContain(`Folder: ${here} will be recorded`);
      expect(answer).toContain("Pull request #7: opened");
      expect(answer).toContain(`The folder "${here}" is recorded`);
      expect(bound()["new-thing"]?.path).toBe(here);
    });

    it("records nothing when the pull request did not open, so no stand-in was saved", async () => {
      const answer = await run(addNew(), fakeUI({ select: SHARE }));
      expect(answer).toBe("proposed");
      expect(existsSync(session.files.local)).toBe(false);
    });

    it("records nothing when sharing an entry that is already personal", async () => {
      seedPersonal({ repos: [mine("scratch")], domains: [] });
      fake.propose.mockImplementationOnce(async () => {
        seedPersonal({ repos: [mine("scratch", { promotion: PROMOTION })], domains: [] });
        return "Pull request #7: opened";
      });
      await run({ action: "share", repo: "scratch" }, fakeUI());
      expect(existsSync(session.files.local)).toBe(false);
    });
  });

  it("adds no folder line to a new domain", async () => {
    const f = fakeUI({ select: KEEP });
    await run({ action: "add_domain", domain: "labs", umbrella: "acme", description: "Experiments" }, f);
    expect(f.select.mock.calls[0]![0]).not.toMatch(/Folder/i);
    expect(existsSync(session.files.local)).toBe(false);
  });
});

describe("add_domain", () => {
  it("writes a personal domain that a repo can then be added to", async () => {
    const f = fakeUI({ select: KEEP });
    expect(await run({ action: "add_domain", domain: "labs", umbrella: "acme", description: "Experiments" }, f)).toContain("personal domain");
    expect(session.index?.group("labs")?.personal).toBeDefined();
    await run(addNew({ domain: "labs" }), f);
    expect(session.index?.ownerDomain("new-thing")?.name).toBe("labs");
  });

  it("names what is missing, and checks before it asks", async () => {
    const f = fakeUI({ select: KEEP });
    expect(await run({ action: "add_domain", domain: "labs" }, f)).toContain("Still needed: umbrella, description.");
    expect(await run({ action: "add_domain", domain: "labs", umbrella: "nope", description: "x" }, f)).toContain("umbrella");
    expect(dialogs(f)).toBe(0);
  });

  it("hands a shared domain to the port as consented", async () => {
    const { propose } = fake;
    const f = fakeUI({ select: SHARE });
    await run({ action: "add_domain", domain: "labs", umbrella: "acme", description: "x" }, f);
    expect(propose).toHaveBeenCalledWith(expect.objectContaining({ kind: "add-domain", consented: true }), f.ui);
  });
});

describe("changing personal entries", () => {
  beforeEach(() => seedPersonal({ repos: [mine("scratch")], domains: [labs()] }));

  it("confirms an edit first and changes only what was passed", async () => {
    const declined = fakeUI({ confirm: false });
    expect(await run({ action: "edit", repo: "scratch", defaultBranch: "trunk" }, declined)).toContain("declined");
    expect(declined.confirm.mock.calls[0]![1]).toContain("Default branch: main -> trunk");
    expect(personalFile().repos[0]?.defaultBranch).toBe("main");

    expect(await run({ action: "edit", repo: "scratch", defaultBranch: "trunk" }, fakeUI({ confirm: true }))).toContain("edited");
    expect(personalFile().repos[0]).toMatchObject({ defaultBranch: "trunk", description: "My scratch" });
  });

  it("returns an over-500 description from an edit with no dialog", async () => {
    const f = fakeUI({ confirm: true });
    expect(await run({ action: "edit", repo: "scratch", description: "x".repeat(600) }, f)).toContain("description");
    expect(dialogs(f)).toBe(0);
  });

  it("confirms a move first, into a domain that follows the target rule", async () => {
    const f = fakeUI({ confirm: false });
    expect(await run({ action: "move", repo: "scratch", domain: "storefront" }, f)).toContain("declined");
    expect(f.confirm.mock.calls[0]![1]).toContain("payments -> storefront");
    expect(personalFile().repos[0]?.domain).toBe("payments");

    expect(await run({ action: "move", repo: "scratch", domain: "acme" }, f)).toContain("domain");
    expect(f.confirm).toHaveBeenCalledTimes(1);

    await run({ action: "move", repo: "scratch", domain: "labs" }, fakeUI({ confirm: true }));
    expect(session.index?.ownerDomain("scratch")?.name).toBe("labs");
  });

  it("confirms a remove first, for a repo and for a domain", async () => {
    expect(await run({ action: "remove", repo: "scratch" }, fakeUI({ confirm: undefined }))).toContain("declined");
    expect(personalFile().repos).toHaveLength(1);
    await run({ action: "remove", repo: "scratch" }, fakeUI({ confirm: true }));
    expect(personalFile().repos).toHaveLength(0);

    expect(await run({ action: "remove", domain: "labs" }, fakeUI({ confirm: false }))).toContain("declined");
    await run({ action: "remove", domain: "labs" }, fakeUI({ confirm: true }));
    expect(personalFile().domains).toHaveLength(0);
  });

  it("will not remove a personal domain that still holds a repo", async () => {
    await run({ action: "move", repo: "scratch", domain: "labs" }, fakeUI({ confirm: true }));
    const f = fakeUI({ confirm: true });
    expect(await run({ action: "remove", domain: "labs" }, f)).toContain("still holds");
    expect(dialogs(f)).toBe(0);
  });

  it("confirms a domain description edit first", async () => {
    const f = fakeUI({ confirm: true });
    expect(await run({ action: "edit_domain", domain: "labs", description: "Better" }, f)).toContain("edited");
    expect(personalFile().domains[0]?.description).toBe("Better");
    expect(f.confirm.mock.calls[0]![1]).toBe("Description: Labs -> Better");
  });

  it("refuses an entry waiting on a pull request, whatever the action", async () => {
    seedPersonal({ repos: [mine("scratch", { promotion: PROMOTION })], domains: [labs({ promotion: PROMOTION })] });
    const f = fakeUI({ confirm: true });
    for (const req of [
      { action: "edit", repo: "scratch", description: "x" },
      { action: "move", repo: "scratch", domain: "storefront" },
      { action: "remove", repo: "scratch" },
      { action: "edit_domain", domain: "labs", description: "x" },
      { action: "remove", domain: "labs" },
      { action: "share", repo: "scratch" },
    ] as const) {
      expect(await run(req, f)).toContain("pull request #7");
    }
    expect(dialogs(f)).toBe(0);
    expect(personalFile().repos[0]?.description).toBe("My scratch");
  });

  it("refuses to share a repo whose personal domain is waiting on a pull request", async () => {
    seedPersonal({ repos: [mine("scratch", { domain: "labs" })], domains: [labs({ promotion: PROMOTION })] });
    const { propose } = fake;
    expect(await run({ action: "share", repo: "scratch" })).toContain("wait for pull request #7 to resolve first");
    expect(propose).not.toHaveBeenCalled();
  });
});

describe("the permanent refusals", () => {
  it.each([
    [{ action: "edit_domain", domain: "acme", description: "x" }, "umbrellas and deployables are changed by the registry's owner, by hand"],
    [{ action: "remove", domain: "payments" }, "removing a shared domain isn't something Rad Agent does; ask the registry's owner"],
  ] as const)("answers %j with its fixed words", async (req, words) => {
    const f = fakeUI({ confirm: true, select: KEEP });
    expect(await run(req, f)).toContain(words);
    expect(dialogs(f)).toBe(0);
  });

  it("refuses to move a shared repo into a personal domain", async () => {
    seedPersonal({ repos: [], domains: [labs()] });
    const { propose } = fake;
    expect(await run({ action: "move", repo: "pay-api", domain: "labs" })).toContain("a personal entry can't change a shared one");
    expect(propose).not.toHaveBeenCalled();
  });

  it("refuses a deployable, and a name change however the tool is called", async () => {
    startSession(smallRegistries.deployable);
    expect(await run({ action: "edit_domain", domain: "payments-prod", description: "x" })).toContain("changed by the registry's owner");

    const tool = createWriteTool(session, fake.port);
    const ctx = { hasUI: true, ui: fakeUI({ confirm: true }).ui, cwd: here } as never;
    const call = async (params: unknown) => ((await tool.execute("id", params, undefined, undefined, ctx)).content[0] as { text: string }).text;
    expect(await call({ action: "edit", repo: "pay-api", new_name: "pay" })).toContain("changing a name");
    expect(await call({ action: "nope" })).toContain("Usage");
  });
});

describe("changing shared entries", () => {
  const longDescription = "d".repeat(612);
  beforeEach(() => startSession(documentWith((doc) => void (doc.repos["pay-api"]!.description = longDescription))));

  it("reaches the port when only default_branch changes on a 612-character description", async () => {
    const { propose } = fake;
    const f = fakeUI();
    expect(await run({ action: "edit", repo: "pay-api", defaultBranch: "trunk" }, f)).toBe("proposed");
    expect(propose).toHaveBeenCalledWith(
      { kind: "edit-repo", name: "pay-api", fields: { defaultBranch: "trunk" }, before: expect.objectContaining({ description: longDescription, domain: "payments" }) },
      f.ui,
    );
  });

  it("returns an over-500 description for a shared edit and a shared domain edit, without calling the port", async () => {
    const { propose } = fake;
    expect(await run({ action: "edit", repo: "pay-api", description: "x".repeat(501) })).toContain("501 characters");
    expect(await run({ action: "edit_domain", domain: "payments", description: "x".repeat(501) })).toContain("501 characters");
    expect(propose).not.toHaveBeenCalled();
  });

  it("hands each supported change to the port, resolved", async () => {
    const { propose } = fake;
    await run({ action: "move", repo: "pay-api", domain: "STOREFRONT" });
    await run({ action: "remove", repo: "ledger" });
    await run({ action: "edit_domain", domain: "payments", description: "Better" });
    expect(propose.mock.calls.map(([req]) => req)).toEqual([
      { kind: "move-repo", name: "pay-api", to: "storefront", repo: expect.objectContaining({ name: "pay-api", description: longDescription }) },
      { kind: "remove-repo", name: "ledger" },
      { kind: "edit-domain", name: "payments", description: "Better" },
    ]);
  });
});

describe("share, check and merge", () => {
  it("shares a personal entry through the port, and refuses a shared one", async () => {
    seedPersonal({ repos: [mine("scratch")], domains: [] });
    const { propose } = fake;
    const f = fakeUI();
    expect(await run({ action: "share", repo: "scratch" }, f)).toBe("proposed");
    expect(propose).toHaveBeenCalledWith({ kind: "share", repo: "scratch" }, f.ui);
    expect(await run({ action: "share", repo: "pay-api" })).toContain("not a personal entry");
    expect(await run({ action: "share" })).toContain("Usage");
  });

  it("needs a pr, then reaches the port", async () => {
    expect(await run({ action: "check" })).toContain("Usage");
    const { check, merge } = fake;
    expect(await run({ action: "check", pr: 7 })).toBe("checked 7");
    expect(await run({ action: "merge", pr: 7 })).toBe("merged 7");
    expect(check).toHaveBeenCalledWith(7, expect.anything());
    expect(merge).toHaveBeenCalledTimes(1);
  });
});

describe("the tool", () => {
  it("is declared sequential and destructive, and takes the lock once when a port stub resolves", async () => {
    const tool = createWriteTool(session, fake.port);
    expect(tool).toMatchObject({ name: "repo_registry_write", executionMode: "sequential", annotations: { readOnlyHint: false, destructiveHint: true } });
    const ctx = { hasUI: true, ui: fakeUI().ui, cwd: here } as never;
    const result = await tool.execute("id", { action: "check", pr: 3 }, undefined, undefined, ctx);
    expect((result.content[0] as { text: string }).text).toBe("checked 3");
  });

  it("carries nothing a hostile registry string says into the dialog", async () => {
    seedPersonal({ repos: [mine("scratch", { description: HOSTILE })], domains: [] });
    const f = fakeUI({ confirm: false });
    await run({ action: "remove", repo: "scratch" }, f);
    expect(f.confirm.mock.calls[0]!.join("\n")).not.toMatch(/[<"\u0007\u202e\u200b]/);
  });
});

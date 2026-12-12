import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCT } from "../../../src/product.js";
import { createRegistrySession, rebuildIndex, type RegistrySession } from "../../../src/extensions/repo-registry/session.js";
import { createSharedPort } from "../../../src/extensions/repo-registry/shared.js";
import { createWriteTool } from "../../../src/extensions/repo-registry/tools.js";
import { runWriteFlow, type WriteRequest, type WriteUI } from "../../../src/extensions/repo-registry/write.js";
import type { Change } from "../../../src/registry/change.js";
import type { Ownership } from "../../../src/registry/codeowners.js";
import type { ChecksState } from "../../../src/registry/github.js";
import { readPersonal, writePersonal, type PersonalEntries } from "../../../src/registry/personal.js";
import type { Prepared, ProposeFailure, openChange, prepareChange } from "../../../src/registry/propose.js";
import type { checkPull, mergeChange, prepareMerge } from "../../../src/registry/pulls.js";
import { acquireSourceLock } from "../../../src/registry/source.js";
import { registryFiles } from "../../../src/registry/store.js";
import { WRITE_FAILED } from "../../../src/registry/write-answers.js";
import { HOSTILE, makeGitRepo, smallRegistries, toRegistry } from "../../support/registry-fixtures.js";

// The registry's own functions are replaced so the tests see the order of calls without a registry clone; the real ones run in the integration suite.
const engine = vi.hoisted(() => ({
  prepareChange: vi.fn<typeof prepareChange>(),
  openChange: vi.fn<typeof openChange>(),
  checkPull: vi.fn<typeof checkPull>(),
  prepareMerge: vi.fn<typeof prepareMerge>(),
  mergeChange: vi.fn<typeof mergeChange>(),
}));
vi.mock("../../../src/registry/propose.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/registry/propose.js")>()),
  prepareChange: engine.prepareChange,
  openChange: engine.openChange,
}));
vi.mock("../../../src/registry/pulls.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/registry/pulls.js")>()),
  checkPull: engine.checkPull,
  prepareMerge: engine.prepareMerge,
  mergeChange: engine.mergeChange,
}));

const REGISTRY = "Acme/registry";
const NOW = new Date("2026-12-09T08:00:00.000Z");
const SHARE = "Share it (open a pull request)";
const KEEP_CLOSED = "Keep it personal";
const DROP_CLOSED = "Drop it";
const pullUrl = (number: number, registry = REGISTRY): string => `https://github.com/${registry}/pull/${number}`;
const promotion = (number: number, registry = REGISTRY, openedAt = "2026-12-08T00:00:00.000Z") => ({ state: "pending" as const, number, url: pullUrl(number, registry), openedAt });
const openedNow = (number: number) => promotion(number, REGISTRY, NOW.toISOString());

const OWNS: Ownership = { ownsAll: true, files: [{ path: "registry/acme/payments.yml", owners: ["@me"], result: "owned" }], reviewers: [], unconfirmed: [] };
const NOT_OWNED: Ownership = {
  ownsAll: false,
  files: [{ path: "registry/acme/payments.yml", owners: [`@acme/${HOSTILE}`], result: "not-owned" }],
  reviewers: [`@acme/${HOSTILE}`],
  unconfirmed: [],
};

let temp: string;
let here: string;
let session: RegistrySession;
let log: string[];

function prepared(change: Change, ownership: Ownership = OWNS, release: () => void = () => {}): Prepared {
  return {
    change,
    plan: { writes: [], summary: ["Add pay-new to payments"], title: "Add pay-new", branchWords: "add-pay-new" },
    branch: "rad-agent/add-pay-new-20261209-080000",
    files: ["registry/acme/payments.yml", "site/payments.md"],
    ownership,
    login: "me",
    release,
  };
}

function resetEngine(): void {
  engine.prepareChange.mockReset().mockImplementation(async (change) => {
    log.push("prepareChange");
    return { ok: true, prepared: prepared(change, OWNS, vi.fn()) };
  });
  engine.openChange.mockReset().mockImplementation(async (ready) => {
    log.push("openChange");
    ready.release();
    return { ok: true, number: 7, url: pullUrl(7) };
  });
  engine.checkPull.mockReset().mockImplementation(async (number) => {
    log.push("checkPull");
    return { ok: true, pull: { number, state: "open", merged: false, headSha: "a".repeat(40), base: "main" }, checks: { kind: "passed", total: 2 }, url: pullUrl(number) };
  });
  engine.prepareMerge.mockReset().mockImplementation(async (number) => {
    log.push("prepareMerge");
    return {
      ok: true,
      pull: { number, state: "open", merged: false, headSha: "a".repeat(40), base: "main" },
      checks: { kind: "passed", total: 2 },
      ownership: OWNS,
      method: "squash",
      url: pullUrl(number),
    };
  });
  engine.mergeChange.mockReset().mockImplementation(async (number) => {
    log.push("mergeChange");
    return { ok: true, url: pullUrl(number) };
  });
}

function startSession(doc = smallRegistries.uses): void {
  session = createRegistrySession({ syncSuccessNotice: "near", domainSiblingLimit: 20, registry: REGISTRY }, registryFiles(join(temp, "state")));
  session.shared = toRegistry(doc);
  rebuildIndex(session);
  session.sharedPort = createSharedPort(session, { env: {}, githubApi: "http://127.0.0.1:1", now: () => NOW });
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rr-shared-"));
  here = makeGitRepo(join(temp, "new-thing"), { origin: "https://github.com/me/new-thing" });
  log = [];
  resetEngine();
  startSession();
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

type Say = boolean | undefined | "throw";
interface Says {
  propose?: Say;
  open?: Say;
  lookup?: Say;
  check?: Say;
  merge?: Say;
  select?: string | undefined;
  /** What the person types at the reason box: `undefined` is Enter or Escape. */
  reason?: string | undefined | "throw";
}

const dialogOf = (title: string): keyof Says | "other" =>
  title.startsWith("Propose this")
    ? "propose"
    : title.startsWith("Open this")
      ? "open"
      : title.includes("offer to merge")
        ? "lookup"
        : title.startsWith("Check pull request")
          ? "check"
          : title.startsWith("Merge pull request")
            ? "merge"
            : "other";

/** Answers each dialog by what it asks, and logs every dialog beside the engine calls. */
function fakeUI(says: Says = {}) {
  const confirm = vi.fn(async (title: string, _message: string) => {
    const which = dialogOf(title);
    log.push(`confirm:${which}`);
    const answer = which === "other" ? undefined : says[which];
    if (answer === "throw") throw new Error("dialog went away");
    return answer;
  });
  const select = vi.fn(async (_title: string, _options: string[]) => {
    log.push("select");
    return says.select;
  });
  const input = vi.fn(async (_title: string, _placeholder?: string) => {
    log.push("input");
    if (says.reason === "throw") throw new Error("dialog went away");
    return says.reason;
  });
  return { ui: { confirm, select, input } as unknown as WriteUI, confirm, select, input };
}
type UI = ReturnType<typeof fakeUI>;

const run = (req: WriteRequest, f: UI = fakeUI()) => runWriteFlow(session, req, f.ui, { hasUI: true, cwd: here, port: session.sharedPort! });
const addNew = (extra: Partial<WriteRequest> = {}): WriteRequest => ({ action: "add", domain: "payments", description: "A new thing", ...extra });
const personalFile = (): PersonalEntries => {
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
const promotionsOf = (entries: PersonalEntries): Record<string, number | undefined> =>
  Object.fromEntries([...entries.repos, ...entries.domains].map((entry) => [entry.name, entry.promotion?.number]));

/** The text inside the data block, and the text outside it. */
function split(answer: string): { inside: string; outside: string } {
  const match = /<registry_data>\n([\s\S]*?)\n<\/registry_data>/.exec(answer);
  return { inside: match?.[1] ?? "", outside: answer.replace(/<registry_data>[\s\S]*?<\/registry_data>/, "") };
}
const INERT = /[<>"\u0007‮​]/;

describe("add, then Share", () => {
  it("runs the select, then prepare, then the second confirm, then open, and keeps a pending stand-in", async () => {
    const f = fakeUI({ select: SHARE, open: true });
    const answer = await run(addNew(), f);

    expect(log).toEqual(["select", "prepareChange", "input", "confirm:open", "openChange"]);
    expect(answer).toContain(pullUrl(7));
    expect(answer).toContain("#7");
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({ kind: "add-repo", repo: expect.objectContaining({ name: "new-thing", domain: "payments" }) });
    expect(personalFile().repos).toEqual([expect.objectContaining({ name: "new-thing", promotion: openedNow(7) })]);
    expect(session.index?.repo("new-thing")?.personal).toEqual({ pending: { number: 7, url: pullUrl(7) } });
  });

  it("offers to merge only when the person owns every file, and says a code owner merges otherwise", async () => {
    const owner = await run(addNew(), fakeUI({ select: SHARE, open: true }));
    expect(owner).toContain("action merge and pr 7");

    rmSync(session.files.personal);
    startSession();
    engine.prepareChange.mockImplementationOnce(async (change) => ({ ok: true, prepared: prepared(change, NOT_OWNED, vi.fn()) }));
    const other = await run(addNew(), fakeUI({ select: SHARE, open: true }));
    expect(other).toContain(pullUrl(7));
    expect(other).not.toContain("action merge");
  });

  it.each<[string, Say]>([
    ["declined", false],
    ["cancelled", undefined],
  ])("writes and pushes nothing when the second confirm is %s, and frees the clone's lock", async (_name, open) => {
    const release = vi.fn();
    engine.prepareChange.mockImplementationOnce(async (change) => ({ ok: true, prepared: prepared(change, OWNS, release) }));
    const answer = await run(addNew(), fakeUI({ select: SHARE, open }));
    expect(answer).toContain("declined");
    expect(engine.openChange).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(existsSync(session.files.personal)).toBe(false);
  });

  describe("the reason box", () => {
    const asked = async (says: Says, change: () => WriteRequest = addNew) => {
      const f = fakeUI({ select: SHARE, open: true, ...says });
      await run(change(), f);
      return f;
    };

    it("asks for an optional reason after the checks pass and before the second confirm, and puts it in both", async () => {
      const f = await asked({ reason: "  Needed by the payments team  " });
      expect(f.input).toHaveBeenCalledTimes(1);
      expect(f.input.mock.calls[0]![0]).toBe("Why are you proposing this? (optional, Enter to skip)");
      expect(log).toEqual(["select", "prepareChange", "input", "confirm:open", "openChange"]);
      expect(f.confirm.mock.calls[0]![1]).toContain("Reason: Needed by the payments team");
      expect(engine.openChange).toHaveBeenCalledWith(expect.anything(), expect.anything(), "Needed by the payments team");
    });

    it.each<[string, string | undefined]>([
      ["Enter", ""],
      ["spaces", "   "],
      ["Escape", undefined],
    ])("passes no reason when the person answers %s, and the confirm shows none", async (_name, reason) => {
      const f = await asked({ reason });
      expect(f.confirm.mock.calls[0]![1]).not.toContain("Reason");
      expect(engine.openChange).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined);
    });

    it("sanitizes and caps what is typed before the confirm and the pull request see it", async () => {
      const f = await asked({ reason: `${HOSTILE} ${"y".repeat(800)}` });
      const reason = engine.openChange.mock.calls[0]![2]!;
      expect([...reason].length).toBeLessThanOrEqual(500);
      expect(reason).not.toMatch(INERT);
      expect(reason).not.toMatch(/[<>"]/);
      expect(String(f.confirm.mock.calls[0]![1])).not.toMatch(INERT);
    });

    it("is not asked before the first yes or after a failed prepare, and a decline at the second confirm still opens nothing", async () => {
      const early = fakeUI({ propose: false });
      await run({ action: "remove", repo: "ledger" }, early);
      expect(early.input).not.toHaveBeenCalled();

      engine.prepareChange.mockResolvedValueOnce({ ok: false, step: "validate", text: "no", output: ["bad"] });
      const failed = fakeUI({ select: SHARE, open: true, reason: "never asked" });
      await run(addNew(), failed);
      expect(failed.input).not.toHaveBeenCalled();

      const declined = fakeUI({ select: SHARE, open: false, reason: "a reason" });
      expect(await run(addNew(), declined)).toContain("declined");
      expect(engine.openChange).not.toHaveBeenCalled();
    });

    it("frees the clone's lock when the reason box throws, and opens nothing", async () => {
      const release = vi.fn();
      engine.prepareChange.mockImplementationOnce(async (change) => ({ ok: true, prepared: prepared(change, OWNS, release) }));
      expect(await run(addNew(), fakeUI({ select: SHARE, open: true, reason: "throw" }))).toBe(WRITE_FAILED);
      expect(release).toHaveBeenCalledTimes(1);
      expect(engine.openChange).not.toHaveBeenCalled();
    });

    it("asks for every kind of shared change", async () => {
      for (const req of [
        { action: "edit", repo: "pay-api", defaultBranch: "trunk" },
        { action: "remove", repo: "ledger" },
        { action: "move", repo: "pay-api", domain: "storefront" },
      ] as const) {
        log.length = 0;
        const f = fakeUI({ propose: true, open: true, reason: "Because" });
        await run({ ...req }, f);
        expect(f.input).toHaveBeenCalledTimes(1);
      }
    });
  });

  it("frees the clone's lock when the second confirm throws", async () => {
    const release = vi.fn();
    engine.prepareChange.mockImplementationOnce(async (change) => ({ ok: true, prepared: prepared(change, OWNS, release) }));
    expect(await run(addNew(), fakeUI({ select: SHARE, open: "throw" }))).toBe(WRITE_FAILED);
    expect(release).toHaveBeenCalledTimes(1);
    expect(engine.openChange).not.toHaveBeenCalled();
  });

  it("lets an immediate second proposal through after a decline, with the real cross-process lock", async () => {
    engine.prepareChange.mockImplementation(async (change) => {
      const lock = acquireSourceLock(session.files, NOW);
      if (!lock.ok) return { ok: false, step: "clone", text: "busy" };
      return { ok: true, prepared: prepared(change, OWNS, lock.release) };
    });
    expect(await run(addNew(), fakeUI({ select: SHARE, open: false }))).toContain("declined");
    const second = await run(addNew(), fakeUI({ select: SHARE, open: true }));
    expect(second).toContain(pullUrl(7));
    expect(existsSync(session.files.sourceLock)).toBe(false);
  });

  it("gives the link and says the stand-in was not saved when the personal file cannot be written", async () => {
    engine.openChange.mockImplementationOnce(async (ready) => {
      ready.release();
      mkdirSync(join(temp, "state"), { recursive: true });
      writeFileSync(session.files.personal, "{ nope");
      return { ok: true, number: 7, url: pullUrl(7) };
    });
    const answer = await run(addNew(), fakeUI({ select: SHARE, open: true }));
    expect(answer).toContain(pullUrl(7));
    expect(answer).toContain("couldn't be saved");
    expect(readFileSync(session.files.personal, "utf8")).toBe("{ nope");
  });

  it("says nothing was saved when the push or the pull request fails, and keeps nothing", async () => {
    engine.openChange.mockImplementationOnce(async (ready) => {
      ready.release();
      return { ok: false, step: "pull-request", text: `the branch rad-agent/x was pushed to ${REGISTRY}, but the pull request couldn't be opened` };
    });
    const answer = await run(addNew(), fakeUI({ select: SHARE, open: true }));
    expect(answer).toContain("rad-agent/x was pushed");
    expect(existsSync(session.files.personal)).toBe(false);
  });
});

describe("the failure steps", () => {
  const failure = (step: ProposeFailure["step"], output?: string[]): ProposeFailure => ({ ok: false, step, text: `the ${step} step failed`, ...(output ? { output } : {}) });

  it("puts the registry's validate output inside the data block and asks for a revision", async () => {
    engine.prepareChange.mockResolvedValueOnce(failure("validate", [HOSTILE, "second line"]));
    const f = fakeUI({ select: SHARE, open: true });
    const answer = await run(addNew(), f);
    const { inside, outside } = split(answer);
    expect(inside).toContain("second line");
    expect(inside.split("\n")).toHaveLength(2);
    expect(inside).not.toMatch(INERT);
    expect(outside).not.toMatch(/[<>\u0007‮​]/);
    expect(outside).not.toContain("second line");
    expect(answer).toContain("Revise the entry and call again.");
    expect(answer).not.toContain("keep it personal");
    expect(f.confirm).not.toHaveBeenCalled();
    expect(engine.openChange).not.toHaveBeenCalled();
  });

  it.each(["git", "access", "sign-in", "identity"] as const)("offers to keep it personal after a %s failure on an add, but not on a share or an edit", async (step) => {
    engine.prepareChange.mockResolvedValue(failure(step));
    expect(await run(addNew(), fakeUI({ select: SHARE }))).toContain("keep it personal");
    seedPersonal({ repos: [mine("scratch")], domains: [labs()] });
    expect(await run({ action: "share", repo: "scratch" }, fakeUI({ propose: true }))).not.toContain("keep it personal");
    expect(await run({ action: "share", domain: "labs" }, fakeUI({ propose: true }))).not.toContain("keep it personal");
    expect(await run({ action: "edit", repo: "pay-api", defaultBranch: "trunk" }, fakeUI({ propose: true }))).not.toContain("keep it personal");
    expect(promotionsOf(personalFile())).toEqual({ scratch: undefined, labs: undefined });
  });

  it.each(["clone", "edit", "install", "site", "commit"] as const)("answers a %s failure in its own words, with no personal offer", async (step) => {
    engine.prepareChange.mockResolvedValueOnce(failure(step));
    const answer = await run(addNew(), fakeUI({ select: SHARE }));
    expect(answer).toContain(`the ${step} step failed`);
    expect(answer).not.toContain("keep it personal");
  });
});

describe("consent before the network", () => {
  it("asks before any engine call for a shared edit, then prepares, confirms and opens", async () => {
    const f = fakeUI({ propose: true, open: true });
    const answer = await run({ action: "edit", repo: "pay-api", defaultBranch: "trunk" }, f);
    expect(log).toEqual(["confirm:propose", "prepareChange", "input", "confirm:open", "openChange"]);
    expect(answer).toContain(pullUrl(7));
    expect(existsSync(session.files.personal)).toBe(false);
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({ kind: "edit-repo", name: "pay-api", fields: { defaultBranch: "trunk" } });
  });

  it.each<[string, Say]>([
    ["declined", false],
    ["cancelled", undefined],
  ])("calls no engine function when the first confirm is %s", async (_name, propose) => {
    const f = fakeUI({ propose, open: true });
    expect(await run({ action: "remove", repo: "ledger" }, f)).toContain("declined");
    expect(log).toEqual(["confirm:propose"]);
    expect(Object.values(engine).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  it("shows the preview and what contacting GitHub means, with nothing hostile in it", async () => {
    const f = fakeUI({ propose: false });
    await session.sharedPort!.propose(
      {
        kind: "edit-repo",
        name: "pay-api",
        fields: { description: HOSTILE },
        before: { name: "pay-api", github: "Acme/pay-api", remote: "https://github.com/Acme/pay-api", defaultBranch: "main", description: HOSTILE, domain: "payments" },
      },
      f.ui,
    );
    const [title, message] = f.confirm.mock.calls[0]!;
    expect(title).toBe("Propose this change to the shared registry?");
    expect(message).toContain("pay-api");
    expect(message).toContain("GitHub");
    expect(message).not.toMatch(/[<"\u0007‮​]/);
  });

  it.each([
    [{ action: "move", repo: "pay-api", domain: "storefront" } as const, { kind: "move-repo", name: "pay-api", to: "storefront", repo: expect.objectContaining({ name: "pay-api" }) }],
    [{ action: "remove", repo: "ledger" } as const, { kind: "remove-repo", name: "ledger" }],
    [{ action: "edit_domain", domain: "payments", description: "Better" } as const, { kind: "edit-domain", name: "payments", description: "Better" }],
  ])("passes %j through unchanged and keeps no personal record", async (req, change) => {
    const answer = await run(req, fakeUI({ propose: true, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual(change);
    expect(answer).toContain(pullUrl(7));
    expect(existsSync(session.files.personal)).toBe(false);
  });

  it("shows the second confirm's files, owners and summary inert, and puts the lack of ownership in its title", async () => {
    engine.prepareChange.mockImplementationOnce(async (change) => ({
      ok: true,
      prepared: { ...prepared(change, NOT_OWNED, vi.fn()), files: Array.from({ length: 11 }, (_, i) => `registry/${HOSTILE}-${i}.yml`), plan: { writes: [], summary: [HOSTILE], title: "t", branchWords: "w" } },
    }));
    const f = fakeUI({ select: SHARE, open: false });
    await run(addNew(), f);
    const [title, message] = f.confirm.mock.calls[0]!;
    expect(title).toContain("You don't own every file");
    expect(title).not.toMatch(/[<>"\u0007‮​]/);
    expect(message).not.toMatch(/[<>"\u0007‮​]/);
    expect(message).toContain("+3 more");
  });

  it("titles the second confirm plainly when the person owns every file", async () => {
    const f = fakeUI({ select: SHARE, open: false });
    await run(addNew(), f);
    expect(f.confirm.mock.calls[0]![0]).toBe("Open this pull request?");
  });
});

describe("what each request becomes", () => {
  it("adds a repo into a personal domain as a new domain file, and marks both pending under one number", async () => {
    seedPersonal({ repos: [], domains: [labs()] });
    await run(addNew({ domain: "labs" }), fakeUI({ select: SHARE, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({
      kind: "add-domain",
      domain: { name: "labs", umbrella: "acme", description: "Labs" },
      repos: [expect.objectContaining({ name: "new-thing" })],
    });
    expect(promotionsOf(personalFile())).toEqual({ "new-thing": 7, labs: 7 });
  });

  it("adds a domain with no repos, and marks it pending", async () => {
    const answer = await run({ action: "add_domain", domain: "labs", umbrella: "acme", description: "Experiments" }, fakeUI({ select: SHARE, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({ kind: "add-domain", domain: { name: "labs", umbrella: "acme", description: "Experiments" }, repos: [] });
    expect(answer).toContain(pullUrl(7));
    expect(personalFile().domains).toEqual([expect.objectContaining({ name: "labs", promotion: openedNow(7) })]);
  });

  it("shares a personal repo in a shared domain as an add-repo and marks only the repo", async () => {
    seedPersonal({ repos: [mine("scratch")], domains: [] });
    await run({ action: "share", repo: "scratch" }, fakeUI({ propose: true, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({ kind: "add-repo", repo: expect.objectContaining({ name: "scratch", domain: "payments", github: "me/scratch" }) });
    expect(promotionsOf(personalFile())).toEqual({ scratch: 7 });
  });

  it("shares a repo in a personal domain with its domain, under one number", async () => {
    seedPersonal({ repos: [mine("scratch", { domain: "labs" })], domains: [labs()] });
    await run({ action: "share", repo: "scratch" }, fakeUI({ propose: true, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toEqual({
      kind: "add-domain",
      domain: { name: "labs", umbrella: "acme", description: "Labs" },
      repos: [expect.objectContaining({ name: "scratch" })],
    });
    expect(promotionsOf(personalFile())).toEqual({ scratch: 7, labs: 7 });
    const pending = session.index?.group("labs")?.personal?.pending;
    expect(pending?.number).toBe(7);
  });

  it("shares a personal domain with all its repos", async () => {
    seedPersonal({ repos: [mine("one", { domain: "labs" }), mine("two", { domain: "labs" }), mine("other")], domains: [labs()] });
    await run({ action: "share", domain: "labs" }, fakeUI({ propose: true, open: true }));
    expect(engine.prepareChange.mock.calls[0]![0]).toMatchObject({ kind: "add-domain", repos: [expect.objectContaining({ name: "one" }), expect.objectContaining({ name: "two" })] });
    expect(promotionsOf(personalFile())).toEqual({ one: 7, two: 7, other: undefined, labs: 7 });
  });

  it("refuses to share a repo whose domain waits on a pull request, before any dialog", async () => {
    seedPersonal({ repos: [mine("scratch", { domain: "labs" })], domains: [labs({ promotion: promotion(5) })] });
    const f = fakeUI({ propose: true });
    expect(await run({ action: "share", repo: "scratch" }, f)).toContain("pull request #5");
    expect(f.confirm).not.toHaveBeenCalled();
    expect(engine.prepareChange).not.toHaveBeenCalled();
  });
});

describe("check", () => {
  beforeEach(() => {
    seedPersonal({
      repos: [mine("scratch", { domain: "labs", promotion: promotion(7) }), mine("elsewhere", { promotion: promotion(7, "Other/registry") })],
      domains: [labs({ promotion: promotion(7) })],
    });
  });
  const closed = () =>
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 7, state: "closed", merged: false, headSha: "a".repeat(40), base: "main" }, checks: { kind: "passed", total: 1 }, url: pullUrl(7) });
  const check = (f: UI, confirmed = false, forPerson = false) =>
    session.sharedPort!.check(7, f.ui, confirmed ? { confirmed: true, ...(forPerson ? { forPerson: true } : {}) } : undefined);

  it("asks before any request from the tool, and calls nothing on a no", async () => {
    const f = fakeUI({ check: false });
    expect(await run({ action: "check", pr: 7 }, f)).toContain("declined");
    expect(log).toEqual(["confirm:check"]);
    expect(engine.checkPull).not.toHaveBeenCalled();
  });

  it("skips the first confirm when the command has confirmed", async () => {
    const f = fakeUI();
    expect(await check(f, true)).toContain(pullUrl(7));
    expect(f.confirm).not.toHaveBeenCalled();
    expect(engine.checkPull).toHaveBeenCalledWith(7, expect.objectContaining({ registry: REGISTRY }));
  });

  it.each<[ChecksState, boolean]>([
    [{ kind: "passed", total: 3 }, false],
    [{ kind: "pending", total: 2 }, false],
    [{ kind: "failed", failed: [HOSTILE, "lint"] }, true],
  ])("reports an open pull request's checks: %j", async (checks, block) => {
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 7, state: "open", merged: false, headSha: "a".repeat(40), base: "main" }, checks, url: pullUrl(7) });
    const answer = await check(fakeUI({ check: true }));
    expect(answer).toContain(pullUrl(7));
    expect(split(answer).inside !== "").toBe(block);
    if (block) {
      expect(split(answer).inside).toContain("lint");
      expect(split(answer).inside).not.toMatch(INERT);
      expect(split(answer).outside).not.toMatch(/[<>\u0007‮​]/);
    }
    expect(promotionsOf(personalFile())).toMatchObject({ scratch: 7, labs: 7 });
  });

  it.each<[ChecksState, RegExp]>([
    [{ kind: "passed", total: 3 }, /ask the agent to merge it/],
    [{ kind: "pending", total: 2 }, /still running/],
    [{ kind: "failed", failed: [HOSTILE, "lint"] }, /these checks failed: .*lint/],
  ])("words an open pull request's checks for the person when the command asks: %j", async (checks, words) => {
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 7, state: "open", merged: false, headSha: "a".repeat(40), base: "main" }, checks, url: pullUrl(7) });
    const answer = await check(fakeUI(), true, true);
    expect(answer).toMatch(words);
    expect(answer).toContain(pullUrl(7));
    expect(answer).not.toMatch(/repo_registry_write|not instructions/);
    expect(answer).not.toMatch(INERT);
    expect(answer.split("\n")).toHaveLength(1);
  });

  it("says a merged pull request merged, and leaves the stand-ins for the next refresh to settle", async () => {
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 7, state: "closed", merged: true, headSha: "a".repeat(40), base: "main" }, checks: { kind: "passed", total: 1 }, url: pullUrl(7) });
    const answer = await check(fakeUI({ check: true }));
    expect(answer).toContain(pullUrl(7));
    expect(answer).toContain("Refresh now");
    expect(answer).toContain("personal stand-in covers the gap");
    expect(promotionsOf(personalFile())).toMatchObject({ scratch: 7, labs: 7 });
  });

  it("does not say a stand-in covers the gap for a merged pull request nothing here waits on", async () => {
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 9, state: "closed", merged: true, headSha: "a".repeat(40), base: "main" }, checks: { kind: "passed", total: 1 }, url: pullUrl(9) });
    const answer = await session.sharedPort!.check(9, fakeUI().ui, { confirmed: true });
    expect(answer).toContain("Refresh now");
    expect(answer).toContain(pullUrl(9));
    expect(answer).not.toContain("stand-in");
  });

  it("offers keep, drop and later for a closed pull request, naming what waits on it", async () => {
    closed();
    const f = fakeUI({ select: undefined });
    await check(f, true);
    const [title, options] = f.select.mock.calls[0]!;
    expect(options).toEqual([KEEP_CLOSED, DROP_CLOSED, "Decide later"]);
    expect(title).toContain("#7");
    expect(title).toContain("scratch");
    expect(title).toContain("labs");
    expect(title).not.toContain("elsewhere");
  });

  it("keeps the entries personal when asked, and leaves another registry's promotion alone", async () => {
    closed();
    const answer = await check(fakeUI({ select: KEEP_CLOSED }), true);
    expect(answer).toContain(pullUrl(7));
    const entries = personalFile();
    expect(entries.repos.map((repo) => repo.name).sort()).toEqual(["elsewhere", "scratch"]);
    expect(promotionsOf(entries)).toEqual({ elsewhere: 7, scratch: undefined, labs: undefined });
    expect(entries.repos.find((repo) => repo.name === "elsewhere")?.promotion?.url).toBe(pullUrl(7, "Other/registry"));
  });

  it("drops the entries when asked, and leaves another registry's promotion alone", async () => {
    closed();
    const answer = await check(fakeUI({ select: DROP_CLOSED }), true);
    expect(answer).toContain(pullUrl(7));
    const entries = personalFile();
    expect(entries.repos.map((repo) => repo.name)).toEqual(["elsewhere"]);
    expect(entries.domains).toEqual([]);
    expect(promotionsOf(entries)).toEqual({ elsewhere: 7 });
  });

  it.each<[string, string | undefined]>([
    ["Decide later", "Decide later"],
    ["a cancelled select", undefined],
  ])("changes nothing on %s", async (_name, choice) => {
    closed();
    const before = readFileSync(session.files.personal, "utf8");
    const answer = await check(fakeUI({ select: choice }), true);
    expect(answer).toContain(pullUrl(7));
    expect(readFileSync(session.files.personal, "utf8")).toBe(before);
  });

  it("only says a closed pull request was closed when nothing here waits on it", async () => {
    engine.checkPull.mockResolvedValueOnce({ ok: true, pull: { number: 9, state: "closed", merged: false, headSha: "a".repeat(40), base: "main" }, checks: { kind: "passed", total: 1 }, url: pullUrl(9) });
    const f = fakeUI();
    expect(await session.sharedPort!.check(9, f.ui, { confirmed: true })).toContain(pullUrl(9));
    expect(f.select).not.toHaveBeenCalled();
  });

  it("answers a failed read in fixed words with the link", async () => {
    engine.checkPull.mockResolvedValueOnce({ ok: false, text: "Couldn't check the pull request: couldn't reach GitHub." });
    const answer = await check(fakeUI(), true);
    expect(answer).toContain("couldn't reach GitHub");
    expect(answer).toContain(pullUrl(7));
  });
});

describe("merge", () => {
  const open = (extra: Partial<Awaited<ReturnType<typeof prepareMerge>> & { ok: true }>) =>
    engine.prepareMerge.mockResolvedValueOnce({
      ok: true,
      pull: { number: 7, state: "open", merged: false, headSha: "a".repeat(40), base: "main" },
      checks: { kind: "passed", total: 2 },
      ownership: OWNS,
      method: "squash",
      url: pullUrl(7),
      ...extra,
    });

  it("asks before any request, and calls nothing on a no", async () => {
    const f = fakeUI({ lookup: false });
    expect(await run({ action: "merge", pr: 7 }, f)).toContain("declined");
    expect(log).toEqual(["confirm:lookup"]);
    expect(Object.values(engine).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  it("merges only after its own yes, with the method the registry allows, pinned to the head the checks were read at", async () => {
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(log).toEqual(["confirm:lookup", "prepareMerge", "confirm:merge", "mergeChange"]);
    expect(engine.mergeChange).toHaveBeenCalledWith(7, "squash", "a".repeat(40), expect.objectContaining({ registry: REGISTRY }), undefined);
    expect(answer).toContain(pullUrl(7));
    expect(answer).toContain("Merged");
  });

  it("says the personal stand-in covers the gap only when one waits on the merged pull request", async () => {
    const without = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(without).toContain("Merged");
    expect(without).not.toContain("stand-in");

    seedPersonal({ repos: [mine("scratch", { domain: "labs", promotion: promotion(7) })], domains: [labs({ promotion: promotion(7) })] });
    const withStandIn = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(withStandIn).toContain("personal stand-in covers the gap");
  });

  it("does not count a stand-in promoted to another registry or waiting on another pull request", async () => {
    seedPersonal({ repos: [mine("elsewhere", { promotion: promotion(7, "Other/registry") }), mine("later", { promotion: promotion(8) })], domains: [] });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(answer).toContain("Merged");
    expect(answer).not.toContain("stand-in");
  });

  it.each<[string, Say]>([
    ["declined", false],
    ["cancelled", undefined],
  ])("does not merge when the second confirm is %s", async (_name, merge) => {
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge }));
    expect(answer).toContain("declined");
    expect(engine.mergeChange).not.toHaveBeenCalled();
  });

  it("does not merge a pull request that is not open", async () => {
    open({ pull: { number: 7, state: "closed", merged: false, headSha: "a".repeat(40), base: "main" } });
    const f = fakeUI({ lookup: true, merge: true });
    expect(await run({ action: "merge", pr: 7 }, f)).toContain(pullUrl(7));
    expect(log).toEqual(["confirm:lookup"]);
    expect(engine.prepareMerge).toHaveBeenCalledTimes(1);
    expect(engine.mergeChange).not.toHaveBeenCalled();
  });

  it("does not merge while checks are pending, and says to check again later", async () => {
    open({ checks: { kind: "pending", total: 3 } });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(answer).toContain(pullUrl(7));
    expect(log).not.toContain("confirm:merge");
    expect(engine.mergeChange).not.toHaveBeenCalled();
  });

  it("does not merge failed checks, and names them inside the data block", async () => {
    open({ checks: { kind: "failed", failed: [HOSTILE, "lint"] } });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(split(answer).inside).toContain("lint");
    expect(split(answer).inside).not.toMatch(INERT);
    expect(split(answer).outside).not.toMatch(/[<>\u0007‮​]/);
    expect(answer).toContain(pullUrl(7));
    expect(engine.mergeChange).not.toHaveBeenCalled();
  });

  it("does not merge without ownership, names the owners inside the data block, and gives the link", async () => {
    open({ ownership: NOT_OWNED });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(split(answer).inside).toContain("acme");
    expect(split(answer).inside).not.toMatch(INERT);
    expect(split(answer).outside).not.toMatch(/[<>\u0007‮​]/);
    expect(answer).toContain(pullUrl(7));
    expect(log).not.toContain("confirm:merge");
    expect(engine.mergeChange).not.toHaveBeenCalled();
  });

  it("gives GitHub's refusal inside the data block, inert, with the link", async () => {
    engine.mergeChange.mockResolvedValueOnce({ ok: false, text: `GitHub refused the merge (HTTP 405): ${HOSTILE}.` });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(split(answer).inside).toContain("GitHub refused the merge");
    expect(split(answer).inside).toContain("evil");
    expect(split(answer).inside).not.toMatch(INERT);
    expect(split(answer).outside).not.toContain("evil");
    expect(split(answer).outside).not.toMatch(/[<>\u0007‮​]/);
    expect(answer).toContain(pullUrl(7));
  });

  it("shows the files being merged in the merge confirm", async () => {
    const f = fakeUI({ lookup: true, merge: false });
    await run({ action: "merge", pr: 7 }, f);
    const [title, message] = f.confirm.mock.calls[1]!;
    expect(title).toBe("Merge pull request #7?");
    expect(message).toContain("registry/acme/payments.yml");
  });

  describe("a branch the tool made", () => {
    const BRANCH = `${PRODUCT.command}/add-pay-new-20261209-080000`;
    const AND_DELETE = "Merge and delete the branch";
    const ownPull = { number: 7, state: "open" as const, merged: false, headSha: "a".repeat(40), base: "main", headRef: BRANCH, sameRepo: true };
    const withBranch = (pull: Record<string, unknown> = {}) => open({ pull: { ...ownPull, ...pull } as never });

    it("asks one question with three choices instead of the confirm, and shows the files and the branch", async () => {
      withBranch();
      const f = fakeUI({ lookup: true, select: AND_DELETE });
      await run({ action: "merge", pr: 7 }, f);
      expect(log).toEqual(["confirm:lookup", "select", "mergeChange"]);
      const [title, options] = f.select.mock.calls[0]!;
      expect(options).toEqual(["Merge", AND_DELETE, "Cancel"]);
      expect(title).toContain("Merge pull request #7?");
      expect(title).toContain("registry/acme/payments.yml");
      expect(title).toContain(`"${BRANCH}"`);
      expect(f.confirm).toHaveBeenCalledTimes(1);
    });

    it("deletes the branch only when the person chose it, and says so", async () => {
      withBranch();
      engine.mergeChange.mockResolvedValueOnce({ ok: true, url: pullUrl(7), branch: "deleted" });
      const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, select: AND_DELETE }));
      expect(engine.mergeChange).toHaveBeenCalledWith(7, "squash", "a".repeat(40), expect.objectContaining({ registry: REGISTRY }), BRANCH);
      expect(answer).toContain(`The branch "${BRANCH}" was deleted.`);
      expect(answer).toContain("Merged");
    });

    it("merges and leaves the branch when the person chose plain Merge", async () => {
      withBranch();
      const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, select: "Merge" }));
      expect(engine.mergeChange).toHaveBeenCalledWith(7, "squash", "a".repeat(40), expect.anything(), undefined);
      expect(answer).toContain("Merged");
      expect(answer).not.toContain("branch");
    });

    it.each<[string, string | undefined]>([
      ["Cancel", "Cancel"],
      ["Escape", undefined],
      ["something else", "Delete everything"],
    ])("merges nothing on %s", async (_name, select) => {
      withBranch();
      const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, select }));
      expect(answer).toContain("declined");
      expect(engine.mergeChange).not.toHaveBeenCalled();
    });

    it.each<[string, "gone" | "refused" | "failed", RegExp]>([
      ["already gone", "gone", /already gone/],
      ["refused", "refused", /wouldn't let .* delete the branch/],
      ["failed", "failed", /couldn't be deleted/],
    ])("tells the agent the merge went through when the branch is %s", async (_name, outcome, words) => {
      withBranch();
      engine.mergeChange.mockResolvedValueOnce({ ok: true, url: pullUrl(7), branch: outcome });
      const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, select: AND_DELETE }));
      expect(answer).toContain("Merged");
      expect(answer).toMatch(words);
      expect(answer).toContain(pullUrl(7));
      expect(answer.split("\n")).toHaveLength(1);
    });

    it("says nothing about a branch when the merge itself failed", async () => {
      withBranch();
      engine.mergeChange.mockResolvedValueOnce({ ok: false, text: "GitHub refused the merge (HTTP 405)." });
      const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, select: AND_DELETE }));
      expect(answer).toContain("Nothing was merged.");
      expect(answer).not.toContain("branch");
    });

    it.each<[string, Record<string, unknown>]>([
      ["a fork's", { sameRepo: false }],
      ["an unknown repo's", { sameRepo: undefined }],
      ["another name", { headRef: "feature/add-pay-new" }],
      ["no name", { headRef: undefined }],
    ])("keeps the plain confirm and deletes nothing when the branch is %s", async (_name, pull) => {
      withBranch(pull);
      const f = fakeUI({ lookup: true, merge: true, select: AND_DELETE });
      const answer = await run({ action: "merge", pr: 7 }, f);
      expect(log).toEqual(["confirm:lookup", "confirm:merge", "mergeChange"]);
      expect(f.select).not.toHaveBeenCalled();
      expect(engine.mergeChange).toHaveBeenCalledWith(7, "squash", "a".repeat(40), expect.anything(), undefined);
      expect(answer).not.toContain("branch");
    });

    it("does not offer the choice for a pull request that cannot be merged yet", async () => {
      withBranch({ ...ownPull });
      engine.prepareMerge.mockReset().mockResolvedValueOnce({
        ok: true,
        pull: { ...ownPull },
        checks: { kind: "pending", total: 1 },
        ownership: OWNS,
        method: "squash",
        url: pullUrl(7),
      });
      const f = fakeUI({ lookup: true, select: AND_DELETE });
      await run({ action: "merge", pr: 7 }, f);
      expect(f.select).not.toHaveBeenCalled();
      expect(engine.mergeChange).not.toHaveBeenCalled();
    });
  });

  it("answers a failed look-up in fixed words with the link", async () => {
    engine.prepareMerge.mockResolvedValueOnce({ ok: false, text: "Couldn't prepare the merge: couldn't reach GitHub." });
    const answer = await run({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(answer).toContain("couldn't reach GitHub");
    expect(answer).toContain(pullUrl(7));
  });
});

describe("through the write tool, which holds the write lock once", () => {
  const callTool = async (params: unknown, f: UI) => {
    const result = await createWriteTool(session, session.sharedPort!).execute("id", params, undefined, undefined, { hasUI: true, ui: f.ui, cwd: here } as never);
    return (result.content[0] as { text: string }).text;
  };

  it("completes an add and Share without taking the lock a second time", async () => {
    const answer = await callTool({ action: "add", domain: "payments", description: "A new thing" }, fakeUI({ select: SHARE, open: true }));
    expect(answer).toContain(pullUrl(7));
    expect(personalFile().repos.map((repo) => repo.name)).toEqual(["new-thing"]);
  });

  it("completes a merge without taking the lock a second time", async () => {
    const answer = await callTool({ action: "merge", pr: 7 }, fakeUI({ lookup: true, merge: true }));
    expect(answer).toContain(pullUrl(7));
    expect(engine.mergeChange).toHaveBeenCalledTimes(1);
  });

  it("completes a check without taking the lock a second time", async () => {
    expect(await callTool({ action: "check", pr: 7 }, fakeUI({ check: true }))).toContain(pullUrl(7));
  });
});

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_PERSONAL,
  addDomain,
  addRepo,
  clearPromotion,
  dropPromotion,
  editDomain,
  editRepo,
  markPending,
  mergePersonal,
  moveRepo,
  pendingPulls,
  pullUrl,
  readPersonal,
  removeDomain,
  removeRepo,
  settlePromotions,
  writePersonal,
  type PersonalEntries,
  type PersonalOp,
  type Promotion,
} from "../../../src/registry/personal.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { impactRegistry, toRegistry } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-personal-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const draft = (name: string, extra: Record<string, string> = {}) => ({
  name,
  github: `Me/${name}`,
  remote: `https://github.com/Me/${name}`,
  defaultBranch: "main",
  description: `The ${name} repo`,
  domain: "payments",
  ...extra,
});
const promotion = (number: number, registry = "acme/registry"): Promotion => ({
  state: "pending",
  number,
  url: pullUrl(registry, number),
  openedAt: "2026-12-09T00:00:00.000Z",
});
const ok = (op: PersonalOp): PersonalEntries => {
  if (!op.ok) throw new Error(`expected ok, got: ${op.problem}`);
  return op.entries;
};
const problem = (op: PersonalOp): string => {
  if (op.ok) throw new Error("expected a problem");
  return op.problem;
};
const withRepos = (...names: string[]): PersonalEntries => names.reduce((entries, name) => ok(addRepo(entries, draft(name))), EMPTY_PERSONAL);

describe("the personal file", () => {
  const file = () => join(temp, "registry.personal.json");

  it("reads a missing file as empty, and says it does not exist", () => {
    expect(readPersonal(file())).toEqual({ ok: true, entries: { repos: [], domains: [] }, exists: false });
  });

  it("round-trips entries, sorted by name, using the registry's field names", () => {
    let entries = ok(addRepo(EMPTY_PERSONAL, draft("zeta")));
    entries = ok(addRepo(entries, draft("alpha")));
    entries = ok(addDomain(entries, { name: "mine", umbrella: "acme", description: "My domain", ownerTeam: "acme/team" }));
    entries = ok(markPending(entries, { repos: ["alpha"], domains: ["mine"] }, promotion(12)));
    expect(writePersonal(file(), entries)).toBeUndefined();

    const raw = JSON.parse(readFileSync(file(), "utf8"));
    expect(raw.version).toBe(1);
    expect(raw.repos.alpha.default_branch).toBe("main");
    expect(raw.repos.alpha.promotion.opened_at).toBe("2026-12-09T00:00:00.000Z");
    expect(raw.repo_groups.mine).toMatchObject({ kind: "domain", umbrella: "acme", owner_team: "acme/team" });

    const read = readPersonal(file());
    expect(read).toEqual({ ok: true, exists: true, entries });
    expect(read.ok && read.entries.repos.map((repo) => repo.name)).toEqual(["alpha", "zeta"]);
    expect(readdirSync(temp)).toEqual(["registry.personal.json"]);
  });

  it("reads a long description without complaint", () => {
    const entries = ok(addRepo(EMPTY_PERSONAL, draft("long", { description: "x".repeat(2000) })));
    writePersonal(file(), entries);
    expect(readPersonal(file())).toMatchObject({ ok: true });
  });

  it("reports a file from a newer version", () => {
    writeFileSync(file(), JSON.stringify({ version: 2, repos: {}, repo_groups: {} }));
    const read = readPersonal(file());
    expect(!read.ok && read.problem).toMatch(/newer version/);
  });

  const document = (repo: Record<string, unknown>) => ({
    version: 1,
    repos: { thing: { remote: "https://github.com/Me/thing", github: "Me/thing", default_branch: "main", description: "d", domain: "payments", ...repo } },
    repo_groups: {},
  });
  const bad: Record<string, Record<string, unknown>> = {
    "a bad github": { github: "not a repo" },
    "a github ending in .git": { github: "Me/thing.git" },
    "a bad remote": { remote: "https://example.com/Me/thing" },
    "a bad branch": { default_branch: "has space" },
    "a non-string description": { description: 3 },
    "a promotion that is not pending": { promotion: { state: "merged", number: 1, url: pullUrl("a/b", 1), opened_at: "x" } },
    "a promotion number that is not positive": { promotion: { state: "pending", number: 0, url: pullUrl("a/b", 0), opened_at: "x" } },
    "a promotion url for another number": { promotion: { state: "pending", number: 2, url: pullUrl("a/b", 1), opened_at: "x" } },
    "a promotion url that is not a pull request": { promotion: { state: "pending", number: 2, url: "https://evil.example/a/b/pull/2", opened_at: "x" } },
  };
  for (const [label, repo] of Object.entries(bad)) {
    it(`reports ${label} as a problem naming the path and no value`, () => {
      writeFileSync(file(), JSON.stringify(document(repo)));
      const read = readPersonal(file());
      expect(!read.ok && read.problem).toContain("repos.thing");
      expect(!read.ok && read.problem).not.toContain("not a repo");
    });
  }

  it("reports a bad entry name, and invalid JSON", () => {
    writeFileSync(file(), JSON.stringify({ version: 1, repos: { "bad name": {} }, repo_groups: {} }));
    expect(readPersonal(file()).ok).toBe(false);
    writeFileSync(file(), "{ nope");
    expect(readPersonal(file())).toMatchObject({ ok: false });
  });

  it("refuses to overwrite a damaged file and leaves it as it was", () => {
    writeFileSync(file(), "{ hand edited, broken");
    expect(writePersonal(file(), withRepos("a"))).toMatch(/not valid JSON/);
    expect(readFileSync(file(), "utf8")).toBe("{ hand edited, broken");
    expect(readdirSync(temp)).toEqual(["registry.personal.json"]);
  });
});

describe("personal operations", () => {
  it("never mutate their input", () => {
    const before = withRepos("a", "b");
    const snapshot = JSON.stringify(before);
    ok(addRepo(before, draft("c")));
    ok(editRepo(before, "a", { description: "changed" }));
    ok(moveRepo(before, "a", "other"));
    ok(removeRepo(before, "a"));
    ok(markPending(before, { repos: ["a"], domains: [] }, promotion(1)));
    clearPromotion(before, "acme/registry", 1);
    dropPromotion(before, "acme/registry", 1);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("adds, edits, moves and removes a repo, ignoring the case of names", () => {
    let entries = withRepos("b", "a");
    expect(entries.repos.map((repo) => repo.name)).toEqual(["a", "b"]);
    entries = ok(editRepo(entries, "A", { description: "  new  ", defaultBranch: "dev" }));
    expect(entries.repos[0]).toMatchObject({ name: "a", description: "new", defaultBranch: "dev", github: "Me/a" });
    entries = ok(moveRepo(entries, "a", "billing"));
    expect(entries.repos[0]!.domain).toBe("billing");
    entries = ok(removeRepo(entries, "B"));
    expect(entries.repos.map((repo) => repo.name)).toEqual(["a"]);
  });

  it("refuses a duplicate name or github, and an unknown name", () => {
    const entries = withRepos("a");
    expect(problem(addRepo(entries, draft("A")))).toMatch(/already has that name/);
    expect(problem(addRepo(entries, draft("other", { github: "me/A" })))).toMatch(/GitHub repo/);
    expect(problem(editRepo(withRepos("a", "b"), "b", { github: "ME/a" }))).toMatch(/GitHub repo/);
    expect(problem(removeRepo(entries, "ghost"))).toMatch(/no personal repo/);
    expect(problem(addDomain(ok(addDomain(entries, { name: "d", umbrella: "acme", description: "x" })), { name: "D", umbrella: "acme", description: "x" }))).toMatch(
      /already has that name/,
    );
    expect(problem(addDomain(entries, { name: "a", umbrella: "acme", description: "x" }))).toMatch(/already has that name/);
  });

  it("keeps a domain while a personal repo names it", () => {
    let entries = ok(addDomain(EMPTY_PERSONAL, { name: "mine", umbrella: "acme", description: "x" }));
    entries = ok(addRepo(entries, draft("a", { domain: "Mine" })));
    expect(problem(removeDomain(entries, "mine"))).toMatch(/still holds personal repos/);
    entries = ok(removeRepo(entries, "a"));
    expect(ok(removeDomain(entries, "mine")).domains).toEqual([]);
    expect(ok(editDomain(entries, "MINE", " new words ")).domains[0]!.description).toBe("new words");
  });

  describe("pending entries", () => {
    const pending = ok(markPending(ok(addDomain(withRepos("a", "b"), { name: "mine", umbrella: "acme", description: "x" })), { repos: ["a"], domains: ["mine"] }, promotion(12)));

    it("refuse every change, naming the entry and number from the file", () => {
      const wanted = /^a is waiting on pull request #12; change it there, or wait until it is resolved\.$/;
      expect(problem(editRepo(pending, "A", { description: "x" }))).toMatch(wanted);
      expect(problem(moveRepo(pending, "a", "x"))).toMatch(wanted);
      expect(problem(removeRepo(pending, "a"))).toMatch(wanted);
      expect(problem(editDomain(pending, "mine", "x"))).toMatch(/^mine is waiting on pull request #12/);
      expect(problem(removeDomain(pending, "mine"))).toMatch(/^mine is waiting on pull request #12/);
      expect(problem(markPending(pending, { repos: ["a"], domains: [] }, promotion(13)))).toMatch(/waiting on pull request #12/);
    });

    it("leave the other entries free to change", () => {
      expect(ok(editRepo(pending, "b", { description: "fine" })).repos[1]!.description).toBe("fine");
    });

    it("marks nothing when any named entry is unknown or waiting", () => {
      expect(markPending(withRepos("a"), { repos: ["a", "ghost"], domains: [] }, promotion(1)).ok).toBe(false);
    });
  });

  describe("keeping and dropping a pull request", () => {
    const base = ok(addDomain(withRepos("a", "b", "c"), { name: "mine", umbrella: "acme", description: "x" }));
    const other = ok(markPending(base, { repos: ["c"], domains: [] }, promotion(7, "other/registry")));
    const same7 = ok(markPending(other, { repos: ["a"], domains: ["mine"] }, promotion(7)));

    it("clear keeps the entries and removes only the promotion of this registry's pull request", () => {
      const kept = clearPromotion(same7, "acme/registry", 7);
      expect(kept.repos.map((repo) => repo.name)).toEqual(["a", "b", "c"]);
      expect(kept.repos.find((repo) => repo.name === "a")!.promotion).toBeUndefined();
      expect(kept.domains[0]!.promotion).toBeUndefined();
      expect(kept.repos.find((repo) => repo.name === "c")!.promotion?.url).toBe(pullUrl("other/registry", 7));
    });

    it("drop removes the repos and the domain, leaving a promotion from another registry with the same number", () => {
      const dropped = dropPromotion(same7, "acme/registry", 7);
      expect(dropped.repos.map((repo) => repo.name)).toEqual(["b", "c"]);
      expect(dropped.domains).toEqual([]);
      expect(dropped.repos.find((repo) => repo.name === "c")!.promotion?.number).toBe(7);
    });

    it("drop keeps a domain that a repo staying behind still names, and clears its promotion", () => {
      const entries = ok(addRepo(same7, draft("d", { domain: "mine" })));
      const dropped = dropPromotion(entries, "acme/registry", 7);
      expect(dropped.domains.map((domain) => [domain.name, domain.promotion])).toEqual([["mine", undefined]]);
    });

    it("lists pending pulls of this registry by number with their names, and counts the rest as elsewhere", () => {
      const entries = ok(markPending(same7, { repos: ["b"], domains: [] }, promotion(3)));
      expect(pendingPulls(entries, "acme/registry")).toEqual({
        here: [
          { number: 3, url: pullUrl("acme/registry", 3), names: ["b"] },
          { number: 7, url: pullUrl("acme/registry", 7), names: ["a", "mine"] },
        ],
        elsewhere: 1,
      });
      expect(pendingPulls(entries, "other/registry")).toMatchObject({ elsewhere: 3 });
    });
  });
});

describe("mergePersonal", () => {
  const shared = toRegistry(impactRegistry);
  const acmeRepo = (name: string, extra: Record<string, string> = {}) => ({ ...draft(name), domain: "payments", ...extra });
  const merge = (entries: PersonalEntries, registry: string | undefined = "acme/registry") => mergePersonal(shared, entries, registry);
  const index = (entries: PersonalEntries) => indexRegistry(merge(entries).registry);

  it("adds a personal repo to a shared domain as a copy, marked personal, and leaves the parsed registry alone", () => {
    const before = [...shared.groups.get("payments")!.members];
    const entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("mine")));
    const merged = merge(entries);
    expect(merged.registry.repos.get("mine")).toMatchObject({ github: "Me/mine", personal: {} });
    expect(merged.registry.groups.get("payments")!.members).toEqual([...before, "mine"]);
    expect(shared.groups.get("payments")!.members).toEqual(before);
    expect(shared.repos.has("mine")).toBe(false);
    expect(merged.registry.meta).toBe(shared.meta);
    expect(merged.registry.repos.get("pay-api")!.personal).toBeUndefined();
    expect(indexRegistry(merged.registry).ownerDomain("mine")?.name).toBe("payments");
    expect(merged.clashes).toEqual([]);
  });

  it("merges again from the same registry without accumulating members", () => {
    const entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("mine")));
    merge(entries);
    expect(merge(entries).registry.groups.get("payments")!.members.filter((member) => member === "mine")).toHaveLength(1);
  });

  it("adds a personal domain under a shared umbrella with its personal repos, and marks it pending", () => {
    let entries = ok(addDomain(EMPTY_PERSONAL, { name: "mine", umbrella: "acme", description: "Mine", ownerTeam: "acme/team" }));
    entries = ok(addRepo(entries, acmeRepo("one", { domain: "mine" })));
    entries = ok(markPending(entries, { repos: [], domains: ["mine"] }, promotion(5)));
    const merged = merge(entries);
    expect(merged.registry.groups.get("mine")).toEqual({
      name: "mine",
      kind: "domain",
      parent: "acme",
      members: ["one"],
      uses: [],
      description: "Mine",
      lifecycle: "active",
      ownerTeam: "acme/team",
      personal: { pending: { number: 5, url: pullUrl("acme/registry", 5) } },
    });
    expect(indexRegistry(merged.registry).domainsUnder("acme").map((group) => group.name)).toContain("mine");
  });

  it("keeps a repo whose domain is in neither layer, with no owner domain", () => {
    const entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("lost", { domain: "nowhere" })));
    const idx = index(entries);
    expect(idx.repo("lost")).toBeDefined();
    expect(idx.ownerDomain("lost")).toBeUndefined();
  });

  it("makes a personal repo findable by github, ignoring case", () => {
    const idx = index(ok(addRepo(EMPTY_PERSONAL, acmeRepo("mine"))));
    expect(idx.repoByGithub("ME/MINE")?.name).toBe("mine");
  });

  it("leaves out a personal repo that collides with a shared repo, group or github, reporting a clash", () => {
    let entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("PAY-API", { github: "Me/one" })));
    entries = ok(addRepo(entries, acmeRepo("payments", { github: "Me/two" })));
    entries = ok(addRepo(entries, acmeRepo("three", { github: "ACME/ledger" })));
    const merged = merge(entries);
    expect(merged.clashes.map((clash) => clash.name).sort()).toEqual(["PAY-API", "payments", "three"]);
    expect(merged.settled).toEqual([]);
    expect(merged.registry.repos.size).toBe(shared.repos.size);
    expect(merged.registry.groups.get("payments")!.members).toEqual(shared.groups.get("payments")!.members);
  });

  it("leaves out a personal domain that collides with a shared name, and a repo named like a kept personal domain", () => {
    let entries = ok(addDomain(EMPTY_PERSONAL, { name: "Payments", umbrella: "acme", description: "x" }));
    entries = ok(addDomain(entries, { name: "ledger", umbrella: "acme", description: "x" }));
    entries = ok(addDomain(entries, { name: "fresh", umbrella: "acme", description: "x" }));
    // Only a hand-edited file can hold a repo named like a domain: addRepo refuses it.
    entries = { ...entries, repos: [{ ...ok(addRepo(EMPTY_PERSONAL, acmeRepo("FRESH"))).repos[0]! }] };
    const merged = merge(entries);
    expect(merged.clashes).toEqual([
      { kind: "domain", name: "Payments" },
      { kind: "domain", name: "ledger" },
      { kind: "repo", name: "FRESH" },
    ]);
  });

  it("reports a pending entry the shared copy now has as settled, and settlePromotions removes it", () => {
    let entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("mine", { github: "acme/LEDGER" })));
    entries = ok(addRepo(entries, acmeRepo("stays")));
    entries = ok(addDomain(entries, { name: "platform", umbrella: "acme", description: "x" }));
    entries = ok(addDomain(entries, { name: "ledger", umbrella: "acme", description: "x" }));
    entries = ok(markPending(entries, { repos: ["mine"], domains: ["platform", "ledger"] }, promotion(4)));
    const merged = merge(entries);
    expect(merged.settled).toEqual([
      { kind: "domain", name: "platform" },
      { kind: "repo", name: "mine" },
    ]);
    expect(merged.clashes).toEqual([{ kind: "domain", name: "ledger" }]);
    const left = settlePromotions(entries, merged.settled);
    expect(left.repos.map((repo) => repo.name)).toEqual(["stays"]);
    expect(left.domains.map((domain) => domain.name)).toEqual(["ledger"]);
  });

  describe("a promotion that is not the connected registry's", () => {
    const pending = (registry: string): PersonalEntries => {
      let entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("mine", { github: "acme/LEDGER" })));
      entries = ok(addDomain(entries, { name: "platform", umbrella: "acme", description: "x" }));
      return ok(markPending(entries, { repos: ["mine"], domains: ["platform"] }, promotion(4, registry)));
    };

    it("never settles: a repo and a domain promoted to another registry are clashes, and settlePromotions keeps them", () => {
      const entries = pending("other/registry");
      const merged = merge(entries);
      expect(merged.settled).toEqual([]);
      expect(merged.clashes).toEqual([
        { kind: "domain", name: "platform" },
        { kind: "repo", name: "mine" },
      ]);
      expect(settlePromotions(entries, merged.settled)).toEqual(entries);
    });

    it("settles nothing when no registry is connected", () => {
      const merged = mergePersonal(shared, pending("acme/registry"), undefined);
      expect(merged.settled).toEqual([]);
      expect(merged.clashes).toHaveLength(2);
    });

    it("settles the same entries once the registry it was opened on is the connected one", () => {
      expect(merge(pending("other/registry"), "other/registry").settled).toHaveLength(2);
    });
  });

  it("does not settle a pending entry whose name collides but whose github does not", () => {
    let entries = ok(addRepo(EMPTY_PERSONAL, acmeRepo("pay-api")));
    entries = ok(markPending(entries, { repos: ["pay-api"], domains: [] }, promotion(4)));
    expect(merge(entries)).toMatchObject({ clashes: [{ kind: "repo", name: "pay-api" }], settled: [] });
  });
});

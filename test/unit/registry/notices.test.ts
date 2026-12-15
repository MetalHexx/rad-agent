import { describe, expect, it } from "vitest";
import { connectFailedNotice, damagedCopyNotice, refreshNotice, refreshProblemWords, settingsNotice } from "../../../src/registry/notices.js";
import type { Registry } from "../../../src/registry/model.js";
import type { RefreshOutcome, RefreshProblem } from "../../../src/registry/refresh.js";
import { REFRESH_PROBLEMS } from "../../../src/registry/store.js";
import { generateRegistry, toRegistry, type RegistryDocument } from "../../support/registry-fixtures.js";

const PROBLEMS: readonly RefreshProblem[] = REFRESH_PROBLEMS;

function withRepos(base: RegistryDocument, domain: string, names: string[]): RegistryDocument {
  const repos = { ...(base.repos as Record<string, Record<string, unknown>>) };
  const groups = JSON.parse(JSON.stringify(base.repo_groups)) as Record<string, { members: string[] }>;
  for (const name of names) {
    repos[name] = { remote: `https://github.com/Acme/${name}`, github: `Acme/${name}`, default_branch: "main", description: name };
    groups[domain]!.members.push(name);
  }
  return { ...base, repos, repo_groups: groups };
}

const base = generateRegistry({ umbrellas: 1, domainsPerUmbrella: 2, reposPerDomain: 1 });
const D0 = "umbrella-0-domain-0";
const D1 = "umbrella-0-domain-1";
const previous: Registry = toRegistry(base);
const opts = { productName: "Rad Agent", copyDate: "2026-12-01", nearDomains: new Set<string>() };

const updated = (next: RegistryDocument, prev: Registry | undefined = previous): RefreshOutcome => ({ kind: "updated", previous: prev, registry: toRegistry(next) });
const failedWith = (problem: RefreshProblem, extra: Partial<Extract<RefreshOutcome, { kind: "failed" }>> = {}): RefreshOutcome => ({
  kind: "failed",
  problem,
  detail: "SECRET-DETAIL",
  ...extra,
});

describe("refreshNotice: success", () => {
  const next = updated(withRepos(base, D0, ["new-a", "new-b"]));

  it("says nothing for an unchanged copy", () => {
    expect(refreshNotice({ kind: "unchanged", registry: previous }, { ...opts, mode: "near" })).toBeUndefined();
  });

  it("follows the mode", () => {
    expect(refreshNotice(next, { ...opts, mode: "off" })).toBeUndefined();
    expect(refreshNotice(next, { ...opts, mode: "updated" })).toEqual({ level: "info", text: "Repo registry updated" });
  });

  it("near names the new repos in near domains and counts the rest", () => {
    const outcome = updated(withRepos(withRepos(base, D0, ["new-a", "new-b"]), D1, ["far-1", "far-2", "far-3"]));
    const notice = refreshNotice(outcome, { ...opts, mode: "near", nearDomains: new Set([D0]) });
    expect(notice).toEqual({ level: "info", text: `Repo registry updated: 2 new in ${D0} (new-a, new-b); 3 elsewhere` });
  });

  it("near matches domain names ignoring case and caps names per domain at 3", () => {
    const outcome = updated(withRepos(base, D0, ["r1", "r2", "r3", "r4", "r5"]));
    const notice = refreshNotice(outcome, { ...opts, mode: "near", nearDomains: new Set([D0.toUpperCase()]) });
    expect(notice?.text).toBe(`Repo registry updated: 5 new in ${D0} (r1, r2, r3, +2)`);
  });

  it("near lists each near domain, and omits elsewhere when it is zero", () => {
    const outcome = updated(withRepos(withRepos(base, D0, ["a1"]), D1, ["b1"]));
    const notice = refreshNotice(outcome, { ...opts, mode: "near", nearDomains: new Set([D0, D1]) });
    expect(notice?.text).toBe(`Repo registry updated: 1 new in ${D0} (a1); 1 new in ${D1} (b1)`);
  });

  it("near is plain when nothing new is near, or there is no previous copy", () => {
    expect(refreshNotice(next, { ...opts, mode: "near" })?.text).toBe("Repo registry updated");
    expect(refreshNotice(next, { ...opts, mode: "near", nearDomains: new Set(["other"]) })?.text).toBe("Repo registry updated");
    expect(refreshNotice({ kind: "updated", registry: toRegistry(withRepos(base, D0, ["x"])) }, { ...opts, mode: "near", nearDomains: new Set([D0]) })?.text).toBe("Repo registry updated");
    expect(refreshNotice(updated(base), { ...opts, mode: "near", nearDomains: new Set([D0]) })?.text).toBe("Repo registry updated");
  });
});

describe("refreshNotice: failure", () => {
  const kept = previous;

  it.each(PROBLEMS.filter((problem) => problem !== "too-new"))("%s with and without a kept copy", (problem) => {
    const words = refreshProblemWords(problem);
    expect(refreshNotice(failedWith(problem, { kept }), { ...opts, mode: "near" })).toEqual({
      level: "error",
      text: `Repo registry refresh failed (${words}); using the copy from 2026-12-01.`,
    });
    expect(refreshNotice(failedWith(problem), { ...opts, mode: "near" })).toEqual({
      level: "error",
      text: `Repo registry is not available yet (${words}).`,
    });
  });

  it("too-new has its own wording", () => {
    expect(refreshNotice(failedWith("too-new", { schemaVersion: 2, kept }), { ...opts, mode: "off" })?.text).toBe(
      "Repo registry needs a newer Rad Agent (schema version 2); using the copy from 2026-12-01.",
    );
    expect(refreshNotice(failedWith("too-new", { schemaVersion: 2 }), { ...opts, mode: "off" })?.text).toBe(
      "Repo registry needs a newer Rad Agent (schema version 2).",
    );
  });

  it("failures show even when success notices are off", () => {
    expect(refreshNotice(failedWith("unreachable"), { ...opts, mode: "off" })?.level).toBe("error");
  });

  it("never shows the detail and strips control characters", () => {
    const hostile = { ...opts, mode: "near" as const, productName: "Rad\u001b[31m Agent\u0007", copyDate: "2026\u202e-12" };
    for (const problem of PROBLEMS) {
      const text = refreshNotice(failedWith(problem, { schemaVersion: 2, kept }), hostile)?.text ?? "";
      expect(text).not.toContain("SECRET-DETAIL");
      expect(text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    }
  });
});

describe("connectFailedNotice", () => {
  it.each(PROBLEMS)("names the registry tried and says nothing changed, for %s", (problem) => {
    const words = refreshProblemWords(problem);
    expect(connectFailedNotice("Nope/nope", problem)).toEqual({ level: "error", text: `Couldn't connect Nope/nope (${words}). Nothing was changed.` });
    expect(connectFailedNotice("Nope/nope", problem, { current: "Acme/registry" })).toEqual({
      level: "error",
      text: `Couldn't connect Nope/nope (${words}). Nothing was changed; still using Acme/registry.`,
    });
  });

  it("puts the problem in parentheses, because two of the problems hold a colon", () => {
    const text = connectFailedNotice("Nope/nope", "access", { current: "Acme/registry" }).text;
    expect(text).toBe("Couldn't connect Nope/nope (access refused: set GH_TOKEN or run gh auth login). Nothing was changed; still using Acme/registry.");
  });

  it("is one line with no control characters, whatever the names hold", () => {
    const hostile = "Evil/\u001b[31mname\u0007\n\u202ex";
    for (const problem of PROBLEMS) {
      const text = connectFailedNotice(hostile, problem, { current: hostile }).text;
      expect(text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(text).not.toContain("\n");
    }
  });
});

describe("refreshProblemWords", () => {
  it("has words for all seven problems, pointing to a login where access is the cause", () => {
    for (const problem of PROBLEMS) expect(refreshProblemWords(problem).length).toBeGreaterThan(5);
    expect(refreshProblemWords("access")).toContain("GH_TOKEN");
    expect(refreshProblemWords("not-found")).toContain("gh auth login");
  });
});

describe("settings and damage notices", () => {
  it("settingsNotice is one error line, or nothing", () => {
    expect(settingsNotice([])).toBeUndefined();
    const one = settingsNotice(['settings.json: "registry" must be x; using unset']);
    expect(one).toMatchObject({ level: "error" });
    expect(one?.text).toContain('"registry"');
    expect(settingsNotice(["a", "b", "c"])?.text).toContain("2 more");
    expect(settingsNotice(["a\u001b[2Jb"])?.text).not.toMatch(/[\p{Cc}]/u);
  });

  it("damagedCopyNotice is a fixed error", () => {
    expect(damagedCopyNotice()).toMatchObject({ level: "error" });
    expect(damagedCopyNotice().text).toContain("damaged");
  });
});

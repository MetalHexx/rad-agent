/**
 * Personal entries: repos and domains the person keeps on this machine, in `registry.personal.json`, until the
 * shared registry has them. The file, its pure edit operations, and the merge that folds them into the registry
 * every read uses. Nothing here throws past its contract, and nothing mutates a value it was given.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DomainDraft, RepoDraft, RepoEdit } from "./checks.js";
import { BRANCH, GITHUB, NAME, OWNER_TEAM, REMOTE, validGithub, type GroupEntry, type PersonalMark, type Registry, type RepoEntry } from "./model.js";
import { PRODUCT } from "../product.js";

export interface Promotion {
  state: "pending";
  number: number;
  url: string;
  openedAt: string;
}
export interface PersonalRepo {
  name: string;
  github: string;
  remote: string;
  defaultBranch: string;
  description: string;
  domain: string;
  promotion?: Promotion;
}
export interface PersonalDomain {
  name: string;
  umbrella: string;
  description: string;
  ownerTeam?: string;
  promotion?: Promotion;
}
/** Each list is sorted by name. */
export interface PersonalEntries {
  repos: PersonalRepo[];
  domains: PersonalDomain[];
}

export const EMPTY_PERSONAL: PersonalEntries = { repos: Object.freeze([]) as unknown as PersonalRepo[], domains: Object.freeze([]) as unknown as PersonalDomain[] };

export type PersonalRead = { ok: true; entries: PersonalEntries; exists: boolean } | { ok: false; problem: string };
export type PersonalOp = { ok: true; entries: PersonalEntries } | { ok: false; problem: string };

export const pullUrl = (registry: string, number: number): string => `https://github.com/${registry}/pull/${number}`;

const SUPPORTED_VERSION = 1;
const PULL_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/\d+$/;
const MAX_KEY_IN_PROBLEM = 40;

const lower = (text: string): string => text.toLowerCase();
const same = (a: string, b: string): boolean => lower(a) === lower(b);
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// ---- reading and writing the file ----

class Invalid extends Error {}
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const printableKey = (key: string): string => key.replace(/[^\x20-\x7e]/g, "?").slice(0, MAX_KEY_IN_PROBLEM);

function fail(path: string, problem: string): never {
  throw new Invalid(`${path} ${problem}`);
}

function text(source: Json, key: string, path: string): string {
  const value = source[key];
  if (typeof value !== "string") fail(`${path}.${key}`, "must be a string");
  return value;
}

function formatted(source: Json, key: string, path: string, pattern: RegExp, test: (value: string) => boolean = (value) => pattern.test(value)): string {
  const value = text(source, key, path);
  if (!test(value)) fail(`${path}.${key}`, "has an unexpected format");
  return value;
}

function parsePromotion(value: unknown, path: string): Promotion | undefined {
  if (value === undefined) return undefined;
  const at = `${path}.promotion`;
  if (!isObject(value)) fail(at, "must be an object");
  if (value.state !== "pending") fail(`${at}.state`, "has an unexpected value");
  const number = value.number;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) fail(`${at}.number`, "must be a positive integer");
  const url = formatted(value, "url", at, PULL_URL);
  const registry = PULL_URL.exec(url)?.[1] ?? "";
  if (url !== pullUrl(registry, number)) fail(`${at}.url`, "does not match its number");
  return { state: "pending", number, url, openedAt: text(value, "opened_at", at) };
}

function parseTable<T extends { name: string }>(table: unknown, label: string, parseEntry: (name: string, value: Json, path: string) => T): T[] {
  if (!isObject(table)) fail(label, "must be an object");
  const entries: T[] = [];
  for (const [name, value] of Object.entries(table)) {
    const path = `${label}.${printableKey(name)}`;
    if (!NAME.test(name)) fail(path, "has an unexpected name");
    if (!isObject(value)) fail(path, "must be an object");
    entries.push(parseEntry(name, value, path));
  }
  return entries.sort(byName);
}

function parseRepo(name: string, value: Json, path: string): PersonalRepo {
  const repo: PersonalRepo = {
    name,
    github: formatted(value, "github", path, GITHUB, validGithub),
    remote: formatted(value, "remote", path, REMOTE),
    defaultBranch: formatted(value, "default_branch", path, BRANCH),
    description: text(value, "description", path),
    domain: formatted(value, "domain", path, NAME),
  };
  const promotion = parsePromotion(value.promotion, path);
  if (promotion) repo.promotion = promotion;
  return repo;
}

function parseDomain(name: string, value: Json, path: string): PersonalDomain {
  const domain: PersonalDomain = {
    name,
    umbrella: formatted(value, "umbrella", path, NAME),
    description: text(value, "description", path),
  };
  if (value.kind !== undefined && value.kind !== "domain") fail(`${path}.kind`, "has an unexpected value");
  if (value.owner_team !== undefined) domain.ownerTeam = formatted(value, "owner_team", path, OWNER_TEAM);
  const promotion = parsePromotion(value.promotion, path);
  if (promotion) domain.promotion = promotion;
  return domain;
}

/**
 * The personal file. A missing file is an empty one (`exists: false`). An unreadable, damaged or newer file comes
 * back as a problem that names the failing path and never a value. A description's length is not checked: reads
 * never reject length. Never throws.
 */
export function readPersonal(file: string): PersonalRead {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, entries: EMPTY_PERSONAL, exists: false };
    return { ok: false, problem: `cannot read ${file}` };
  }
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return { ok: false, problem: `${file} is not valid JSON` };
  }
  try {
    if (!isObject(document)) fail(file, "must be an object");
    const version = document.version;
    if (typeof version === "number" && Number.isInteger(version) && version > SUPPORTED_VERSION) {
      return { ok: false, problem: `${file} was made by a newer version of ${PRODUCT.name}` };
    }
    if (version !== SUPPORTED_VERSION) fail(`${file} version`, "must be 1");
    const repos = parseTable(document.repos ?? {}, "repos", parseRepo);
    const domains = parseTable(document.repo_groups ?? {}, "repo_groups", parseDomain);
    return { ok: true, entries: { repos, domains }, exists: true };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, problem: `${file}: ${error.message}` };
    throw error;
  }
}

const promotionJson = (promotion: Promotion | undefined): Record<string, unknown> =>
  promotion ? { promotion: { state: promotion.state, number: promotion.number, url: promotion.url, opened_at: promotion.openedAt } } : {};

function toDocument(entries: PersonalEntries): unknown {
  return {
    version: SUPPORTED_VERSION,
    repos: Object.fromEntries(
      entries.repos.map((repo) => [
        repo.name,
        {
          remote: repo.remote,
          github: repo.github,
          default_branch: repo.defaultBranch,
          description: repo.description,
          domain: repo.domain,
          ...promotionJson(repo.promotion),
        },
      ]),
    ),
    repo_groups: Object.fromEntries(
      entries.domains.map((domain) => [
        domain.name,
        {
          kind: "domain",
          umbrella: domain.umbrella,
          description: domain.description,
          ...(domain.ownerTeam === undefined ? {} : { owner_team: domain.ownerTeam }),
          ...promotionJson(domain.promotion),
        },
      ]),
    ),
  };
}

/**
 * Writes the personal file atomically (a temp file, then a rename). An existing file that cannot be parsed is
 * refused and left untouched, so a hand-damaged file is never overwritten. Returns a problem, or `undefined`.
 */
export function writePersonal(file: string, entries: PersonalEntries): string | undefined {
  const existing = readPersonal(file);
  if (!existing.ok) return existing.problem;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(toDocument(entries), null, 2)}\n`);
    renameSync(tmp, file);
    return undefined;
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Best effort: the write failure below is the one worth reporting.
    }
    return error instanceof Error ? error.message : String(error);
  }
}

// ---- pure operations ----

const done = (entries: PersonalEntries): PersonalOp => ({ ok: true, entries });
const refuse = (problem: string): PersonalOp => ({ ok: false, problem });
const waiting = (name: string, promotion: Promotion): string =>
  `${name} is waiting on pull request #${promotion.number}; change it there, or wait until it is resolved.`;

const findRepo = (entries: PersonalEntries, name: string): PersonalRepo | undefined => entries.repos.find((repo) => same(repo.name, name));
const findDomain = (entries: PersonalEntries, name: string): PersonalDomain | undefined => entries.domains.find((domain) => same(domain.name, name));
const sortedRepos = (repos: PersonalRepo[]): PersonalRepo[] => [...repos].sort(byName);
const sortedDomains = (domains: PersonalDomain[]): PersonalDomain[] => [...domains].sort(byName);

/** A personal repo the operation may change: it exists and is not waiting on a pull request. */
function openRepo(entries: PersonalEntries, name: string): { repo: PersonalRepo } | { problem: string } {
  const repo = findRepo(entries, name);
  if (!repo) return { problem: "no personal repo has that name" };
  return repo.promotion ? { problem: waiting(repo.name, repo.promotion) } : { repo };
}

function openDomain(entries: PersonalEntries, name: string): { domain: PersonalDomain } | { problem: string } {
  const domain = findDomain(entries, name);
  if (!domain) return { problem: "no personal domain has that name" };
  return domain.promotion ? { problem: waiting(domain.name, domain.promotion) } : { domain };
}

function replaceRepo(entries: PersonalEntries, name: string, change: (repo: PersonalRepo) => PersonalRepo): PersonalOp {
  const found = openRepo(entries, name);
  if ("problem" in found) return refuse(found.problem);
  const updated = change(found.repo);
  const clash = entries.repos.find((repo) => repo !== found.repo && same(repo.github, updated.github));
  if (clash) return refuse("another personal repo already has that GitHub repo");
  return done({ ...entries, repos: sortedRepos(entries.repos.map((repo) => (repo === found.repo ? updated : repo))) });
}

export function addRepo(entries: PersonalEntries, draft: RepoDraft): PersonalOp {
  if (findRepo(entries, draft.name) || findDomain(entries, draft.name)) return refuse("a personal entry already has that name");
  if (entries.repos.some((repo) => same(repo.github, draft.github))) return refuse("a personal repo already has that GitHub repo");
  const repo: PersonalRepo = {
    name: draft.name,
    github: draft.github,
    remote: draft.remote,
    defaultBranch: draft.defaultBranch,
    description: draft.description.trim(),
    domain: draft.domain,
  };
  return done({ ...entries, repos: sortedRepos([...entries.repos, repo]) });
}

export function editRepo(entries: PersonalEntries, name: string, fields: RepoEdit): PersonalOp {
  return replaceRepo(entries, name, (repo) => ({
    ...repo,
    ...(fields.github === undefined ? {} : { github: fields.github }),
    ...(fields.remote === undefined ? {} : { remote: fields.remote }),
    ...(fields.defaultBranch === undefined ? {} : { defaultBranch: fields.defaultBranch }),
    ...(fields.description === undefined ? {} : { description: fields.description.trim() }),
  }));
}

export function moveRepo(entries: PersonalEntries, name: string, domain: string): PersonalOp {
  return replaceRepo(entries, name, (repo) => ({ ...repo, domain }));
}

export function removeRepo(entries: PersonalEntries, name: string): PersonalOp {
  const found = openRepo(entries, name);
  if ("problem" in found) return refuse(found.problem);
  return done({ ...entries, repos: entries.repos.filter((repo) => repo !== found.repo) });
}

export function addDomain(entries: PersonalEntries, draft: DomainDraft): PersonalOp {
  if (findRepo(entries, draft.name) || findDomain(entries, draft.name)) return refuse("a personal entry already has that name");
  const domain: PersonalDomain = { name: draft.name, umbrella: draft.umbrella, description: draft.description.trim() };
  if (draft.ownerTeam !== undefined) domain.ownerTeam = draft.ownerTeam;
  return done({ ...entries, domains: sortedDomains([...entries.domains, domain]) });
}

export function editDomain(entries: PersonalEntries, name: string, description: string): PersonalOp {
  const found = openDomain(entries, name);
  if ("problem" in found) return refuse(found.problem);
  const updated = { ...found.domain, description: description.trim() };
  return done({ ...entries, domains: entries.domains.map((domain) => (domain === found.domain ? updated : domain)) });
}

export function removeDomain(entries: PersonalEntries, name: string): PersonalOp {
  const found = openDomain(entries, name);
  if ("problem" in found) return refuse(found.problem);
  if (entries.repos.some((repo) => same(repo.domain, found.domain.name))) {
    return refuse(`${found.domain.name} still holds personal repos; move or remove them first.`);
  }
  return done({ ...entries, domains: entries.domains.filter((domain) => domain !== found.domain) });
}

/** Marks the named entries as waiting on one pull request. An entry that is already waiting is refused. */
export function markPending(entries: PersonalEntries, names: { repos: string[]; domains: string[] }, promotion: Promotion): PersonalOp {
  const repoTargets = new Set<PersonalRepo>();
  const domainTargets = new Set<PersonalDomain>();
  for (const name of names.repos) {
    const found = openRepo(entries, name);
    if ("problem" in found) return refuse(found.problem);
    repoTargets.add(found.repo);
  }
  for (const name of names.domains) {
    const found = openDomain(entries, name);
    if ("problem" in found) return refuse(found.problem);
    domainTargets.add(found.domain);
  }
  return done({
    repos: entries.repos.map((repo) => (repoTargets.has(repo) ? { ...repo, promotion } : repo)),
    domains: entries.domains.map((domain) => (domainTargets.has(domain) ? { ...domain, promotion } : domain)),
  });
}

const without = <T extends { promotion?: Promotion }>(entry: T): T => {
  const { promotion: _promotion, ...rest } = entry;
  return rest as T;
};

/** A promotion belongs to the connected registry only when its url is that registry's pull request url. */
const belongsTo = (entry: { promotion?: Promotion }, registry: string, number: number): boolean =>
  entry.promotion !== undefined && entry.promotion.url === pullUrl(registry, number);

/** The entry waits on a pull request of the connected registry, whichever number. */
const promotedHere = (entry: { promotion?: Promotion }, registry: string | undefined): boolean =>
  registry !== undefined && entry.promotion !== undefined && belongsTo(entry, registry, entry.promotion.number);

/** The pull request was merged: the entries it named stay, as ordinary personal entries again. */
export function clearPromotion(entries: PersonalEntries, registry: string, number: number): PersonalEntries {
  return {
    repos: entries.repos.map((repo) => (belongsTo(repo, registry, number) ? without(repo) : repo)),
    domains: entries.domains.map((domain) => (belongsTo(domain, registry, number) ? without(domain) : domain)),
  };
}

/** The pull request was closed: its repos are removed; its domain too unless a repo that stays still names it. */
export function dropPromotion(entries: PersonalEntries, registry: string, number: number): PersonalEntries {
  const repos = entries.repos.filter((repo) => !belongsTo(repo, registry, number));
  const domains = entries.domains.flatMap((domain) => {
    if (!belongsTo(domain, registry, number)) return [domain];
    return repos.some((repo) => same(repo.domain, domain.name)) ? [without(domain)] : [];
  });
  return { repos, domains };
}

/**
 * The pull requests personal entries wait on. `here` are those of the connected registry, grouped by number; a
 * promotion from another registry is only counted, as `elsewhere` entries.
 */
export function pendingPulls(
  entries: PersonalEntries,
  registry: string,
): { here: Array<{ number: number; url: string; names: string[] }>; elsewhere: number } {
  const here = new Map<number, { number: number; url: string; names: string[] }>();
  let elsewhere = 0;
  for (const entry of [...entries.repos, ...entries.domains]) {
    const promotion = entry.promotion;
    if (!promotion) continue;
    if (!promotedHere(entry, registry)) {
      elsewhere += 1;
      continue;
    }
    const pull = here.get(promotion.number) ?? { number: promotion.number, url: promotion.url, names: [] };
    pull.names.push(entry.name);
    here.set(promotion.number, pull);
  }
  const sorted = [...here.values()].sort((a, b) => a.number - b.number);
  for (const pull of sorted) pull.names.sort();
  return { here: sorted, elsewhere };
}

// ---- the merge ----

export interface Clash {
  kind: "repo" | "domain";
  name: string;
}
export interface Merged {
  registry: Registry;
  clashes: Clash[];
  settled: Clash[];
}

const markOf = (promotion: Promotion | undefined): PersonalMark =>
  promotion ? { pending: { number: promotion.number, url: promotion.url } } : {};

/**
 * Folds personal entries into the shared registry, marked as personal. Shared wins every collision: a personal
 * entry that collides is left out and reported in `clashes`, or in `settled` when it was pending on a pull request
 * of `registry`, the connected one, and the shared copy now has it. A promotion to another registry never settles,
 * and with no registry nothing does. The parsed registry is never mutated: a shared domain that gains members is
 * a copy.
 */
export function mergePersonal(shared: Registry, personal: PersonalEntries, registry: string | undefined): Merged {
  const sharedNames = new Set([...shared.repos.keys(), ...shared.groups.keys()].map(lower));
  const sharedGithubs = new Set([...shared.repos.values()].map((repo) => lower(repo.github)));
  const sharedGroupNames = new Set([...shared.groups.keys()].map(lower));
  const clashes: Clash[] = [];
  const settled: Clash[] = [];

  const repos = new Map(shared.repos);
  const groups = new Map(shared.groups);
  const keptDomains = new Map<string, GroupEntry>();
  const sharedCopies = new Map<string, GroupEntry>();

  for (const domain of personal.domains) {
    if (sharedNames.has(lower(domain.name))) {
      const shows = promotedHere(domain, registry) && sharedGroupNames.has(lower(domain.name));
      (shows ? settled : clashes).push({ kind: "domain", name: domain.name });
      continue;
    }
    const entry: GroupEntry = {
      name: domain.name,
      kind: "domain",
      parent: domain.umbrella,
      members: [],
      uses: [],
      description: domain.description,
      lifecycle: "active",
      personal: markOf(domain.promotion),
    };
    if (domain.ownerTeam !== undefined) entry.ownerTeam = domain.ownerTeam;
    keptDomains.set(lower(domain.name), entry);
    groups.set(domain.name, entry);
  }

  const sharedDomain = (name: string): GroupEntry | undefined => {
    for (const group of shared.groups.values()) if (same(group.name, name)) return group;
    return undefined;
  };

  for (const repo of personal.repos) {
    const githubClash = sharedGithubs.has(lower(repo.github));
    if (githubClash || sharedNames.has(lower(repo.name)) || keptDomains.has(lower(repo.name))) {
      (githubClash && promotedHere(repo, registry) ? settled : clashes).push({ kind: "repo", name: repo.name });
      continue;
    }
    const entry: RepoEntry = {
      name: repo.name,
      github: repo.github,
      remote: repo.remote,
      defaultBranch: repo.defaultBranch,
      description: repo.description,
      personal: markOf(repo.promotion),
    };
    repos.set(repo.name, entry);

    const own = keptDomains.get(lower(repo.domain));
    if (own) {
      own.members.push(repo.name);
      continue;
    }
    const inShared = sharedDomain(repo.domain);
    if (inShared?.kind !== "domain") continue;
    const copy = sharedCopies.get(inShared.name) ?? { ...inShared, members: [...inShared.members] };
    copy.members.push(repo.name);
    sharedCopies.set(inShared.name, copy);
    groups.set(inShared.name, copy);
  }

  return { registry: { meta: shared.meta, repos, groups }, clashes, settled };
}

/** Removes the entries the merge found already in the shared registry. */
export function settlePromotions(personal: PersonalEntries, settled: Clash[]): PersonalEntries {
  const gone = (kind: Clash["kind"], name: string): boolean => settled.some((clash) => clash.kind === kind && same(clash.name, name));
  return {
    repos: personal.repos.filter((repo) => !gone("repo", repo.name)),
    domains: personal.domains.filter((domain) => !gone("domain", domain.name)),
  };
}

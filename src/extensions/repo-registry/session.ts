import { refreshProblemWords } from "../../registry/notices.js";
import {
  EMPTY_PERSONAL,
  mergePersonal,
  readPersonal,
  settlePromotions,
  writePersonal,
  type Clash,
  type PersonalEntries,
  type PersonalOp,
} from "../../registry/personal.js";
import type { RefreshOutcome } from "../../registry/refresh.js";
import type { Registry } from "../../registry/model.js";
import type { Standing } from "../../registry/recognize.js";
import { indexRegistry } from "../../registry/tree.js";
import type { Freshness } from "../../registry/answers.js";
import type { BindingsFile } from "../../registry/bindings.js";
import type { RepoRegistrySettings } from "../../registry/settings.js";
import type { LastRefresh, RegistryFiles } from "../../registry/store.js";
import type { RegistryIndex } from "../../registry/tree.js";
import type { SharedPort } from "./shared-port.js";

/**
 * Everything one session of the extension knows, held in the factory's closure and read by the tools and the
 * command at call time, so a refresh that lands mid-session reaches them at once. The system prompt section is the
 * exception: it is built once at session start and never changes.
 */
export interface RegistrySession {
  settings: RepoRegistrySettings;
  files: RegistryFiles;
  /** The shared copy as last read or fetched, kept apart from `index` so a rebuild never loses it. */
  shared?: Registry;
  /** The personal entries as last read; empty when the file is missing or unreadable. */
  personal: PersonalEntries;
  /** Set when the personal file could not be read; the entries then read as empty. */
  personalProblem?: string;
  /** Personal entries left out of `index` because the shared copy has the same name or `github`. */
  clashes: Clash[];
  /** Where the agent stood at session start. Undefined while there is no index. */
  standing?: Standing;
  /** Lower-case `github` the `add` action would register for an unregistered repo with a github.com remote. */
  offerIdentity?: string;
  /** Whether the offer to register this repo has been made in this session. */
  offered: boolean;
  /** Serializes `repo_registry_write`'s personal-file writes; see `withWriteLock`. */
  writeLock: Promise<unknown>;
  /** The shared copy with personal entries merged in. Undefined: no usable copy. */
  index?: RegistryIndex;
  /** Fixed words only: "no copy yet", "the local copy is damaged", or `refreshProblemWords(problem)`. */
  unavailable?: string;
  /** Undefined while there is no copy. */
  freshness?: Freshness;
  bindings: BindingsFile;
  /** Both variants, built at session start from one index snapshot. */
  sections?: { plain: string; withHabits: string };
  /** The variant chosen at the first `before_agent_start`, then fixed. */
  section?: string;
  /** This process's last refresh. */
  lastRefresh?: LastRefresh;
  /** What changes to the shared registry go through. Set at load when a registry is connected; the write tool is given the same port. */
  sharedPort?: SharedPort;
}

export function createRegistrySession(settings: RepoRegistrySettings, files: RegistryFiles): RegistrySession {
  return { settings, files, personal: EMPTY_PERSONAL, clashes: [], offered: false, writeLock: Promise.resolve(), bindings: { bindings: {} } };
}

/** `YYYY-MM-DD` of the copy's `meta.generated_at`. */
export function copyDateOf(index: RegistryIndex): string {
  return index.registry.meta.generatedAt.slice(0, 10);
}

const clashKey = (clash: Clash): string => `${clash.kind}:${clash.name.toLowerCase()}`;

/**
 * Rebuilds `index` from `shared` plus the personal entries, and returns the clashes that were not there at the last
 * rebuild. Entries the shared copy now has (a merged promotion of the connected registry) are removed from the
 * personal file, re-read first so another session's changes survive; a failed write is ignored, because the next
 * rebuild settles again. Without `shared` there is no index.
 */
export function rebuildIndex(session: RegistrySession): Clash[] {
  const { shared } = session;
  if (!shared) {
    delete session.index;
    return [];
  }
  const before = new Set(session.clashes.map(clashKey));
  const registry = session.settings.registry;
  let merged = mergePersonal(shared, session.personal, registry);
  if (merged.settled.length > 0) {
    const fresh = readPersonal(session.files.personal);
    if (fresh.ok) {
      const settled = settlePromotions(fresh.entries, merged.settled);
      if (writePersonal(session.files.personal, settled) === undefined) {
        session.personal = settled;
        merged = mergePersonal(shared, settled, registry);
      }
    }
  }
  session.index = indexRegistry(merged.registry);
  session.clashes = merged.clashes;
  return merged.clashes.filter((clash) => !before.has(clashKey(clash)));
}

/**
 * Serializes the personal-file writes `repo_registry_write` makes. Not re-entrant: exactly one caller takes it for
 * each piece of work, and nothing called from inside `fn` takes it again.
 */
export function withWriteLock<T>(session: RegistrySession, fn: () => Promise<T>): Promise<T> {
  const run = session.writeLock.then(fn);
  session.writeLock = run.catch(() => undefined);
  return run;
}

/**
 * Applies one edit to the personal file and rebuilds the index. Call only while holding the write lock. The file is
 * re-read first, so entries another session added are kept. Returns a problem, or `undefined`; refuses when the file
 * cannot be read.
 */
export function updatePersonal(session: RegistrySession, op: (fresh: PersonalEntries) => PersonalOp): string | undefined {
  const fresh = readPersonal(session.files.personal);
  if (!fresh.ok) return fresh.problem;
  const result = op(fresh.entries);
  if (!result.ok) return result.problem;
  const problem = writePersonal(session.files.personal, result.entries);
  if (problem !== undefined) return problem;
  session.personal = result.entries;
  delete session.personalProblem;
  rebuildIndex(session);
  return undefined;
}

/**
 * Feeds a finished refresh to the tools and returns the clashes it newly caused. The sections and the chosen `section`
 * are left as they were. A new copy replaces the current one only when it was updated, none was held, or `replace`
 * says the registry itself changed.
 */
export function applyRefresh(session: RegistrySession, outcome: RefreshOutcome, at: Date, replace = false): Clash[] {
  const registry = outcome.kind === "failed" ? outcome.kept : outcome.registry;
  let clashes: Clash[] = [];
  if (registry && (replace || outcome.kind === "updated" || !session.shared)) {
    session.shared = registry;
    clashes = rebuildIndex(session);
  }

  if (outcome.kind === "failed") {
    session.lastRefresh = { at: at.toISOString(), ok: false, problem: outcome.problem };
    if (session.index) session.freshness = { kind: "refresh-failed", copyDate: copyDateOf(session.index) };
    else session.unavailable = refreshProblemWords(outcome.problem);
    return clashes;
  }
  session.lastRefresh = { at: at.toISOString(), ok: true };
  if (session.index) {
    session.freshness = { kind: "current", copyDate: copyDateOf(session.index) };
    delete session.unavailable;
  }
  return clashes;
}

/** Owner domains of the repos the person has bound, which is where a new repo is worth a mention. */
export function nearDomains(session: RegistrySession): ReadonlySet<string> {
  const names = new Set<string>();
  const { index } = session;
  if (!index) return names;
  for (const repo of Object.keys(session.bindings.bindings)) {
    const domain = index.ownerDomain(repo);
    if (domain) names.add(domain.name);
  }
  return names;
}

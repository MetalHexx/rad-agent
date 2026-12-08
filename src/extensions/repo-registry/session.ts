import { refreshProblemWords } from "../../registry/notices.js";
import type { RefreshOutcome } from "../../registry/refresh.js";
import { indexRegistry } from "../../registry/tree.js";
import type { Freshness } from "../../registry/answers.js";
import type { BindingsFile } from "../../registry/bindings.js";
import type { Standing } from "../../registry/recognize.js";
import type { RepoRegistrySettings } from "../../registry/settings.js";
import type { LastRefresh, RegistryFiles } from "../../registry/store.js";
import type { RegistryIndex } from "../../registry/tree.js";

/**
 * Everything one session of the extension knows, held in the factory's closure and read by the tools and the
 * command at call time, so a refresh that lands mid-session reaches them at once. The system prompt section is the
 * exception: it is built once at session start and never changes.
 */
export interface RegistrySession {
  settings: RepoRegistrySettings;
  files: RegistryFiles;
  /** Undefined: no usable copy. */
  index?: RegistryIndex;
  /** Fixed words only: "no copy yet", "the local copy is damaged", or `refreshProblemWords(problem)`. */
  unavailable?: string;
  /** Undefined while there is no copy. */
  freshness?: Freshness;
  bindings: BindingsFile;
  standing?: Standing;
  /** Both variants, built at session start from one index snapshot. */
  sections?: { plain: string; withHabits: string };
  /** The variant chosen at the first `before_agent_start`, then fixed. */
  section?: string;
  /** This process's last refresh. */
  lastRefresh?: LastRefresh;
}

export function createRegistrySession(settings: RepoRegistrySettings, files: RegistryFiles): RegistrySession {
  return { settings, files, bindings: { bindings: {} } };
}

/** `YYYY-MM-DD` of the copy's `meta.generated_at`. */
export function copyDateOf(index: RegistryIndex): string {
  return index.registry.meta.generatedAt.slice(0, 10);
}

/**
 * Feeds a finished refresh to the tools. The sections and the chosen `section` are left as they were. A new copy
 * replaces the current one only when it was updated, none was held, or `replace` says the registry itself changed.
 */
export function applyRefresh(session: RegistrySession, outcome: RefreshOutcome, at: Date, replace = false): void {
  const registry = outcome.kind === "failed" ? outcome.kept : outcome.registry;
  if (registry && (replace || outcome.kind === "updated" || !session.index)) session.index = indexRegistry(registry);

  if (outcome.kind === "failed") {
    session.lastRefresh = { at: at.toISOString(), ok: false, problem: outcome.problem };
    if (session.index) session.freshness = { kind: "refresh-failed", copyDate: copyDateOf(session.index) };
    else session.unavailable = refreshProblemWords(outcome.problem);
    return;
  }
  session.lastRefresh = { at: at.toISOString(), ok: true };
  if (session.index) {
    session.freshness = { kind: "current", copyDate: copyDateOf(session.index) };
    delete session.unavailable;
  }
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

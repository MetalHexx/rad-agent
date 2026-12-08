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

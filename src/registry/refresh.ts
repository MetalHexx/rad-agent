import { fetchPublishedCommit, fetchRegistryText, RegistryFetchError, type GitHubSource } from "./github.js";
import { parseRegistry, type Registry } from "./model.js";
import { readCopy, readSyncState, writeCopy, writeSyncState, type RegistryFiles, type SyncState } from "./store.js";

export type RefreshProblem = "unreachable" | "access" | "not-found" | "bad-response" | "invalid" | "too-new" | "write";

export type RefreshOutcome =
  | { kind: "unchanged"; registry?: Registry }
  | { kind: "updated"; previous?: Registry; registry: Registry }
  | {
      kind: "failed";
      problem: RefreshProblem;
      /** For logs and tests only: it never reaches the agent or a notice. */
      detail: string;
      schemaVersion?: number;
      /** The last good copy, still in use. */
      kept?: Registry;
    };

type Failure = Extract<RefreshOutcome, { kind: "failed" }>;

function recordedState(state: SyncState, now: Date, problem?: RefreshProblem): SyncState {
  return { ...state, lastRefresh: { at: now.toISOString(), ok: problem === undefined, ...(problem ? { problem } : {}) } };
}

/**
 * Brings the local copy up to date with the commit `published` points at. The commit is compared first and nothing
 * is downloaded when it is unchanged. A new copy replaces the old only after it parses, byte for byte; any failure
 * leaves the old files alone and reports the last good copy as `kept`. The outcome is recorded in the sync state
 * unless `recordOutcome` is false and the refresh failed. Never throws.
 */
export async function refreshRegistry(o: {
  files: RegistryFiles;
  source: GitHubSource;
  now: Date;
  recordOutcome?: boolean;
}): Promise<RefreshOutcome> {
  const { files, source, now } = o;
  const state = readSyncState(files);
  const copy = readCopy(files);
  const previous = copy.kind === "ok" ? copy.registry : undefined;
  const record = (problem?: RefreshProblem): void => {
    if (problem !== undefined && o.recordOutcome === false) return;
    writeSyncState(files, recordedState(readSyncState(files), now, problem));
  };
  const fail = (problem: RefreshProblem, detail: string, extra: { schemaVersion?: number } = {}): Failure => {
    record(problem);
    return { kind: "failed", problem, detail, ...extra, ...(previous ? { kept: previous } : {}) };
  };

  try {
    const commit = await fetchPublishedCommit(source);
    if (commit === state.publishedCommit && previous) {
      record();
      return { kind: "unchanged", registry: previous };
    }

    const text = await fetchRegistryText(source, commit);
    const parsed = parseRegistry(text);
    if (!parsed.ok) {
      if (parsed.reason === "too-new") return fail("too-new", parsed.detail, { schemaVersion: parsed.schemaVersion });
      return fail("invalid", parsed.detail);
    }

    const writeProblem = writeCopy(files, text);
    if (writeProblem !== undefined) return fail("write", writeProblem);
    writeSyncState(files, { publishedCommit: commit, fetchedAt: now.toISOString(), lastRefresh: { at: now.toISOString(), ok: true } });
    return { kind: "updated", ...(previous ? { previous } : {}), registry: parsed.registry };
  } catch (error) {
    if (error instanceof RegistryFetchError) return fail(error.kind === "too-large" ? "invalid" : error.kind, error.message);
    return fail("unreachable", error instanceof Error ? error.message : String(error));
  }
}

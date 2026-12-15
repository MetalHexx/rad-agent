import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseRegistry, type Registry } from "./model.js";

export interface RegistryFiles {
  dir: string;
  /** The copy: exactly the bytes GitHub served. */
  registry: string;
  /** Where the copy came from and how the last refresh went. */
  sync: string;
  /** The person's own bindings. */
  local: string;
  /** The person's own repo and domain entries, not yet in the shared registry. */
  personal: string;
  /** Rad Agent's own write-only clone of the registry. Reads never use it. */
  source: string;
  /** `{ lockHash }`: the `package-lock.json` the clone's `node_modules` was last installed from. */
  sourceInstall: string;
  /** Exists while registry scripts may have run in the clone since it was last known clean. */
  sourceScripts: string;
  /** Held while one Rad Agent process has a change in the clone, so no other process resets it. */
  sourceLock: string;
}

export function registryFiles(dir: string): RegistryFiles {
  return {
    dir,
    registry: join(dir, "registry.json"),
    sync: join(dir, "registry.sync.json"),
    local: join(dir, "registry.local.json"),
    personal: join(dir, "registry.personal.json"),
    source: join(dir, "source"),
    sourceInstall: join(dir, "source.install.json"),
    sourceScripts: join(dir, "source.scripts"),
    sourceLock: join(dir, "source.lock"),
  };
}

/** Every way a refresh can fail. The type and the sync-file reader both come from this list. */
export const REFRESH_PROBLEMS = ["unreachable", "access", "not-found", "bad-response", "invalid", "too-new", "write"] as const;
export type RefreshProblem = (typeof REFRESH_PROBLEMS)[number];

export interface LastRefresh {
  /** ISO time. */
  at: string;
  ok: boolean;
  problem?: RefreshProblem;
}

export interface SyncState {
  publishedCommit?: string;
  fetchedAt?: string;
  lastRefresh?: LastRefresh;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readLastRefresh(value: unknown): LastRefresh | undefined {
  if (!isRecord(value) || typeof value.at !== "string" || typeof value.ok !== "boolean") return undefined;
  const last: LastRefresh = { at: value.at, ok: value.ok };
  const problem = REFRESH_PROBLEMS.find((known) => known === value.problem);
  if (problem) last.problem = problem;
  return last;
}

/** The sync state, or `{}` when the file is missing, unreadable or not an object. Never throws. */
export function readSyncState(files: RegistryFiles): SyncState {
  try {
    const parsed: unknown = JSON.parse(readFileSync(files.sync, "utf8"));
    if (!isRecord(parsed)) return {};
    const state: SyncState = {};
    if (typeof parsed.publishedCommit === "string") state.publishedCommit = parsed.publishedCommit;
    if (typeof parsed.fetchedAt === "string") state.fetchedAt = parsed.fetchedAt;
    const last = readLastRefresh(parsed.lastRefresh);
    if (last) state.lastRefresh = last;
    return state;
  } catch {
    return {};
  }
}

/** Writes `text` to `file` through a temp file and a rename, creating `dir`. Returns a failure message, or `undefined`. Never throws. */
export function writeAtomic(file: string, dir: string, text: string): string | undefined {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, text);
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

/** Writes the sync state atomically. Returns a failure message, or `undefined`. Never throws. */
export function writeSyncState(files: RegistryFiles, state: SyncState): string | undefined {
  return writeAtomic(files.sync, files.dir, `${JSON.stringify(state, null, 2)}\n`);
}

export type CopyRead =
  | { kind: "none" }
  | { kind: "ok"; registry: Registry }
  | { kind: "bad"; problem: string; tooNew?: number };

/** Reads and validates the local copy. Never throws. */
export function readCopy(files: RegistryFiles): CopyRead {
  let text: string;
  try {
    text = readFileSync(files.registry, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    return { kind: "bad", problem: "the copy could not be read" };
  }
  const parsed = parseRegistry(text);
  if (parsed.ok) return { kind: "ok", registry: parsed.registry };
  return {
    kind: "bad",
    problem: parsed.detail,
    ...(parsed.reason === "too-new" && parsed.schemaVersion !== undefined ? { tooNew: parsed.schemaVersion } : {}),
  };
}

/** Writes the copy byte for byte, atomically. Returns a failure message, or `undefined`. Never throws. */
export function writeCopy(files: RegistryFiles, text: string): string | undefined {
  return writeAtomic(files.registry, files.dir, text);
}

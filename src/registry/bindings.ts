import { existsSync, readFileSync } from "node:fs";
import { findGitLocation } from "./location.js";
import { remoteIdentity } from "./identity.js";
import type { RegistryIndex } from "./tree.js";

export interface Binding {
  /** Absolute path of the working folder. */
  path: string;
  /** ISO time the folder was bound. */
  boundAt: string;
}

/** Keyed by registry repo name. */
export interface BindingsFile {
  bindings: Record<string, Binding>;
}

export type BindingsRead = { ok: true; file: BindingsFile } | { ok: false; problem: string };

export type BindingStatus =
  | { kind: "bound"; path: string }
  | { kind: "stale"; path: string; why: "missing" | "different-repo" }
  | { kind: "unbound" };

/** The bindings file; a missing file is an empty one, and an unusable one comes back as a problem. */
export function readBindings(file: string): BindingsRead {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, file: { bindings: {} } };
    return { ok: false, problem: `cannot read ${file}: ${(error as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: `${file} is not valid JSON` };
  }
  const table = (parsed as { bindings?: unknown } | null)?.bindings;
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    return { ok: false, problem: `${file} has no "bindings" object` };
  }
  const bindings: Record<string, Binding> = {};
  for (const [name, value] of Object.entries(table)) {
    const entry = value as Partial<Binding> | null;
    if (typeof entry?.path !== "string" || typeof entry.boundAt !== "string") {
      return { ok: false, problem: `${file} has an invalid binding` };
    }
    bindings[name] = { path: entry.path, boundAt: entry.boundAt };
  }
  return { ok: true, file: { bindings } };
}

/**
 * Whether a repo's binding still points at that repo: the folder exists and has a remote that is the repo's GitHub
 * identity, ignoring case. A stale binding is reported, never removed.
 */
export function bindingStatus(index: RegistryIndex, repo: string, bindings: BindingsFile): BindingStatus {
  const entry = index.repo(repo);
  const key = Object.keys(bindings.bindings).find((name) => name === entry?.name) ??
    Object.keys(bindings.bindings).find((name) => name.toLowerCase() === entry?.name.toLowerCase());
  const binding = key === undefined ? undefined : bindings.bindings[key];
  if (!entry || !binding) return { kind: "unbound" };
  if (!existsSync(binding.path)) return { kind: "stale", path: binding.path, why: "missing" };
  const wanted = entry.github.toLowerCase();
  const same = findGitLocation(binding.path)?.remotes.some((remote) => remoteIdentity(remote.url) === wanted);
  return same ? { kind: "bound", path: binding.path } : { kind: "stale", path: binding.path, why: "different-repo" };
}

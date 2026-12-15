/** The registry's read model: the published `registry.json`, parsed and validated into typed entries. */

export const SUPPORTED_SCHEMA_VERSION = 1;

export type Lifecycle = "active" | "sandbox" | "deprecated";

/** Set on an entry that came from `registry.personal.json`; `pending` carries the pull request it is waiting on. */
export interface PersonalMark {
  pending?: { number: number; url: string };
}

export interface RepoEntry {
  name: string;
  github: string;
  remote: string;
  defaultBranch: string;
  description: string;
  /** Set only by `mergePersonal`; `parseRegistry` never sets it. */
  personal?: PersonalMark;
}

export interface GroupEntry {
  name: string;
  kind: string;
  parent?: string;
  members: string[];
  uses: string[];
  description: string;
  lifecycle: Lifecycle;
  ownerTeam?: string;
  /** Set only by `mergePersonal`; `parseRegistry` never sets it. */
  personal?: PersonalMark;
}

export interface RegistryMeta {
  schemaVersion: number;
  sourceSha: string;
  generatedAt: string;
}

export interface Registry {
  meta: RegistryMeta;
  repos: ReadonlyMap<string, RepoEntry>;
  groups: ReadonlyMap<string, GroupEntry>;
}

export type ParseResult =
  | { ok: true; registry: Registry }
  | { ok: false; reason: "parse" | "too-new" | "invalid"; detail: string; schemaVersion?: number };

const SOURCE_SHA = /^[0-9a-f]{40}$/;
const GENERATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
export const GITHUB = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/([A-Za-z0-9._-]{1,100})$/;
export const REMOTE = /^(?:https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+|git@github\.com:[A-Za-z0-9-]+\/[A-Za-z0-9._-]+)$/i;
export const OWNER_TEAM = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\/[a-z0-9](?:[a-z0-9_:-]*[a-z0-9])?$/;
// Git ref names cannot hold whitespace or control characters. Nothing else is refused: the branch is sanitized where it is printed.
export const BRANCH = /^[^\u0000- \u007f]{0,255}$/;
const MAX_KEY_IN_DETAIL = 40;

class Invalid extends Error {}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** A key from the untrusted document, made printable and short enough to put in a problem line. */
function printableKey(key: string): string {
  return key.replace(/[^\x20-\x7e]/g, "?").slice(0, MAX_KEY_IN_DETAIL);
}

function fail(path: string, problem: string): never {
  throw new Invalid(`${path} ${problem}`);
}

function stringField(source: Json, key: string, path: string): string {
  const value = source[key];
  if (typeof value !== "string") fail(`${path}.${key}`, "must be a string");
  return value;
}

function formatField(source: Json, key: string, path: string, pattern: RegExp, test = (value: string) => pattern.test(value)): string {
  const value = stringField(source, key, path);
  if (!test(value)) fail(`${path}.${key}`, "has an unexpected format");
  return value;
}

function nameList(source: Json, key: string, path: string, required: boolean): string[] {
  const value = source[key];
  if (value === undefined && !required) return [];
  if (!Array.isArray(value)) fail(`${path}.${key}`, "must be an array");
  for (const item of value) {
    if (typeof item !== "string" || !NAME.test(item)) fail(`${path}.${key}`, "has an unexpected format");
  }
  return value as string[];
}

function parseMeta(meta: unknown): RegistryMeta {
  if (!isObject(meta)) fail("meta", "must be an object");
  const version = meta.schema_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) fail("meta.schema_version", "must be a positive integer");
  const sourceSha = formatField(meta, "source_sha", "meta", SOURCE_SHA);
  const generatedAt = formatField(meta, "generated_at", "meta", GENERATED_AT);
  return { schemaVersion: version, sourceSha, generatedAt };
}

/** Whether a `github` value's repo name is one GitHub allows: not `.` or `..`, and not ending in `.git`. */
export function validGithub(text: string): boolean {
  const repoName = GITHUB.exec(text)?.[1];
  return repoName !== undefined && repoName !== "." && repoName !== ".." && !/\.git$/i.test(repoName);
}

function parseRepo(name: string, value: unknown): RepoEntry {
  const path = `repos.${printableKey(name)}`;
  if (!isObject(value)) fail(path, "must be an object");
  const github = formatField(value, "github", path, GITHUB, validGithub);
  const remote = formatField(value, "remote", path, REMOTE);
  return {
    name,
    github,
    remote,
    defaultBranch: formatField(value, "default_branch", path, BRANCH),
    description: stringField(value, "description", path),
  };
}

function parseGroup(name: string, value: unknown): GroupEntry {
  const path = `repo_groups.${printableKey(name)}`;
  if (!isObject(value)) fail(path, "must be an object");
  const entry: GroupEntry = {
    name,
    kind: stringField(value, "kind", path),
    members: nameList(value, "members", path, true),
    uses: nameList(value, "uses", path, false),
    description: stringField(value, "description", path),
    lifecycle: "active",
  };
  if (value.parent !== undefined) entry.parent = formatField(value, "parent", path, NAME);
  if (value.owner_team !== undefined) entry.ownerTeam = formatField(value, "owner_team", path, OWNER_TEAM);
  if (value.lifecycle !== undefined) {
    const lifecycle = stringField(value, "lifecycle", path);
    if (lifecycle === "sandbox" || lifecycle === "deprecated") entry.lifecycle = lifecycle;
  }
  return entry;
}

function parseTable<T>(table: unknown, label: string, parseEntry: (name: string, value: unknown) => T): Map<string, T> {
  if (!isObject(table)) fail(label, "must be an object");
  const entries = new Map<string, T>();
  for (const [name, value] of Object.entries(table)) {
    if (!NAME.test(name)) fail(`${label}.${printableKey(name)}`, "has an unexpected name");
    entries.set(name, parseEntry(name, value));
  }
  return entries;
}

/**
 * Parses and validates the published document. The text is untrusted, so identifiers the agent may act on are held
 * to the registry's formats and a rejection names only the failing path, never a value. Unknown fields are ignored
 * and an unrecognized `lifecycle` reads as "active"; a document from a newer schema is reported as `too-new`.
 */
export function parseRegistry(text: string): ParseResult {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false, reason: "parse", detail: "the registry is not valid JSON" };
  }
  try {
    if (!isObject(document)) fail("registry", "must be an object");
    const rawVersion = isObject(document.meta) ? document.meta.schema_version : undefined;
    if (typeof rawVersion === "number" && Number.isInteger(rawVersion) && rawVersion > SUPPORTED_SCHEMA_VERSION) {
      return { ok: false, reason: "too-new", detail: `the registry uses schema version ${rawVersion}`, schemaVersion: rawVersion };
    }
    const meta = parseMeta(document.meta);
    const repos = parseTable(document.repos, "repos", parseRepo);
    const groups = parseTable(document.repo_groups, "repo_groups", parseGroup);
    return { ok: true, registry: { meta, repos, groups } };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, reason: "invalid", detail: error.message };
    throw error;
  }
}

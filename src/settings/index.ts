import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One setting a built-in extension declares: its schema fragment and the runtime check that must agree with it. */
export interface SettingSpec {
  /** Shown by editors through the schema; free prose. */
  description: string;
  /** The phrase after "must be" in a problem line, such as "a whole number from 0 to 100". Defaults to `description`. */
  expects?: string;
  /** `undefined` means "no default: the key is unset". */
  default: unknown;
  /** The key's JSON Schema fragment (type, enum, minimum...). */
  schema: Record<string, unknown>;
  accepts(value: unknown): boolean;
}

export type SettingsSpec = Readonly<Record<string, SettingSpec>>;

/** One source of values, highest priority first when passed to `resolveSettings`. */
export interface SettingsLayer {
  name: string;
  values: Readonly<Record<string, unknown>>;
}

export interface ResolvedSettings {
  /** Every spec key: the first layer that has an accepted value, else the default. */
  values: Record<string, unknown>;
  /** The layer name per key, or "default". */
  from: Record<string, string>;
  /** One short line per rejected value or unreadable file. */
  problems: string[];
}

export const SETTINGS_FILE = "settings.json";
export const SCHEMA_FILE = "settings.schema.json";

const SCHEMA_KEY = "$schema";
const PERSON_LAYER = "person";
const UNREADABLE = `${SETTINGS_FILE} could not be read; using defaults`;

/** The folder a built-in extension keeps its settings and data in: `<stateDir>/builtin/<extension>`. */
export function builtinDir(stateDir: string, extension: string): string {
  return join(stateDir, "builtin", extension);
}

function describeValue(value: unknown): string {
  return value === undefined ? "unset" : JSON.stringify(value);
}

/**
 * Resolves every key in `spec` independently: the first layer (in the order given) holding a value the spec
 * accepts wins, else the default. A rejected value falls through to the next layer and adds one problem line.
 * Keys not in the spec, and `$schema`, are ignored.
 */
export function resolveSettings(spec: SettingsSpec, layers: readonly SettingsLayer[]): ResolvedSettings {
  const values: Record<string, unknown> = {};
  const from: Record<string, string> = {};
  const problems: string[] = [];

  for (const [key, entry] of Object.entries(spec)) {
    const rejected: string[] = [];
    let value = entry.default;
    let source = "default";
    for (const layer of layers) {
      if (!Object.hasOwn(layer.values, key) || layer.values[key] === undefined) continue;
      const candidate = layer.values[key];
      if (entry.accepts(candidate)) {
        value = candidate;
        source = layer.name;
        break;
      }
      rejected.push(layer.name === PERSON_LAYER ? SETTINGS_FILE : layer.name);
    }
    values[key] = value;
    from[key] = source;
    for (const where of rejected) {
      problems.push(`${where}: "${key}" must be ${entry.expects ?? entry.description}; using ${describeValue(value)}`);
    }
  }
  return { values, from, problems };
}

function readObject(file: string): { values: Record<string, unknown> } | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { values: {} } : undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return { values: parsed as Record<string, unknown> };
  } catch {
    return undefined;
  }
}

/** A missing file is no values and no problem; unparseable JSON or a non-object is no values and a problem. */
export function readSettingsFile(dir: string): { values: Record<string, unknown>; problem?: string } {
  const read = readObject(join(dir, SETTINGS_FILE));
  return read ? { values: read.values } : { values: {}, problem: UNREADABLE };
}

/** The person's own settings file in `dir`, then the spec's defaults. */
export function loadSettings(dir: string, spec: SettingsSpec): ResolvedSettings {
  const file = readSettingsFile(dir);
  const resolved = resolveSettings(spec, [{ name: PERSON_LAYER, values: file.values }]);
  return file.problem ? { ...resolved, problems: [file.problem, ...resolved.problems] } : resolved;
}

/** The JSON Schema (2020-12) for an extension's settings file; an editor flags typos through `additionalProperties`. */
export function settingsSchema(title: string, spec: SettingsSpec): Record<string, unknown> {
  const properties: Record<string, unknown> = { [SCHEMA_KEY]: { type: "string" } };
  for (const [key, entry] of Object.entries(spec)) {
    properties[key] = {
      ...entry.schema,
      description: entry.description,
      ...(entry.default === undefined ? {} : { default: entry.default }),
    };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    type: "object",
    properties,
    additionalProperties: false,
  };
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function failure(action: string, error: unknown): string {
  return `${action}: ${error instanceof Error ? error.message : String(error)}`;
}

/** Writes `settings.schema.json` into an existing `dir`, only when its text would change. Never throws. */
export function ensureSchemaCopy(dir: string, schema: Record<string, unknown>): string | undefined {
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return undefined;
    const file = join(dir, SCHEMA_FILE);
    const text = `${JSON.stringify(schema, null, 2)}\n`;
    if (existsSync(file) && readFileSync(file, "utf8") === text) return undefined;
    writeAtomic(file, text);
    return undefined;
  } catch (error) {
    return failure(`${SCHEMA_FILE} could not be written`, error);
  }
}

/**
 * Applies `changes` to the person's settings file (a value of `undefined` deletes the key), creating the folder
 * and writing `$schema` first. An unparseable file is left untouched. Never throws.
 */
export function updateSettingsFile(dir: string, changes: Record<string, unknown>): string | undefined {
  const current = readObject(join(dir, SETTINGS_FILE));
  if (!current) return UNREADABLE.replace("; using defaults", "; it was left unchanged");
  try {
    const { [SCHEMA_KEY]: _ignored, ...rest } = current.values;
    for (const [key, value] of Object.entries(changes)) {
      if (key === SCHEMA_KEY) continue;
      if (value === undefined) delete rest[key];
      else rest[key] = value;
    }
    mkdirSync(dir, { recursive: true });
    const next = { [SCHEMA_KEY]: `./${SCHEMA_FILE}`, ...rest };
    writeAtomic(join(dir, SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`);
    return undefined;
  } catch (error) {
    return failure(`${SETTINGS_FILE} could not be written`, error);
  }
}

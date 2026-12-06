import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { buildLayout, installLayout, type RunningBuild } from "../layout.js";

export type ManagedKey = "npmCommand" | "shellPath";
export type ManagedValue = string[] | string;
export type ManagedOutcome = "unchanged" | "written" | "removed" | "user-owned";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Loaded = { kind: "ok"; data: JsonObject } | { kind: "invalid" };

function loadObject(file: string): Loaded {
  if (!existsSync(file)) return { kind: "ok", data: {} };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isObject(parsed) ? { kind: "ok", data: parsed } : { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
}

function writeJsonAtomic(file: string, data: JsonObject): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Keeps one pi setting in `<agentDir>/settings.json` at the value this product wants, but only while
 * the product owns it: the key is absent or still holds the value last written (recorded in
 * `<hostDir>/managed-settings.json`). Anything else is the user's choice and is never touched.
 */
export function ensureManagedSetting(input: {
  agentDir: string;
  hostDir: string;
  key: ManagedKey;
  desired: ManagedValue | undefined;
}): ManagedOutcome {
  const { agentDir, hostDir, key, desired } = input;
  const settingsFile = join(agentDir, "settings.json");
  const recordFile = join(hostDir, "managed-settings.json");

  const settings = loadObject(settingsFile);
  if (settings.kind === "invalid") return "user-owned";
  const record = loadObject(recordFile);
  const recorded: JsonObject = record.kind === "ok" ? { ...record.data } : {};

  const current = settings.data[key];
  const owned = current === undefined || isDeepStrictEqual(current, recorded[key]);
  if (!owned) return "user-owned";

  let outcome: ManagedOutcome = "unchanged";
  if (desired !== undefined) {
    if (!isDeepStrictEqual(current, desired)) {
      settings.data[key] = desired;
      writeJsonAtomic(settingsFile, settings.data);
      outcome = "written";
    }
    recorded[key] = desired;
  } else {
    if (current !== undefined) {
      delete settings.data[key];
      writeJsonAtomic(settingsFile, settings.data);
      outcome = "removed";
    }
    delete recorded[key];
  }

  if (record.kind === "invalid" || !isDeepStrictEqual(recorded, record.data)) {
    writeJsonAtomic(recordFile, recorded);
  }
  return outcome;
}

/**
 * Like `ensureManagedSetting`, but a failure is reported through `note` and not thrown: keeping a setting
 * current must never stop a launch, yet a user whose settings file cannot be written should be told why.
 */
export function tryEnsureManagedSetting(
  input: Parameters<typeof ensureManagedSetting>[0],
  note: (line: string) => void,
): ManagedOutcome | undefined {
  try {
    return ensureManagedSetting(input);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    note(`could not update the "${input.key}" setting in ${join(input.agentDir, "settings.json")}: ${reason}`);
    return undefined;
  }
}

/** pi installs npm package sources with this command; the build's own npm wrapper keeps the basename `npm`. */
export function desiredNpmCommand(build: RunningBuild | undefined, platform: NodeJS.Platform): string[] | undefined {
  return build ? [buildLayout.npm(build.root, platform)] : undefined;
}

/**
 * Windows only: our Portable Git's bash, when no Program Files Git exists. pi checks only the first
 * `git.exe` on PATH, and ours is appended last, so without this pi would skip it.
 */
export function desiredShellPath(input: {
  installRoot: string | undefined;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
}): string | undefined {
  const { installRoot, platform, env, exists = existsSync } = input;
  if (platform !== "win32" || !installRoot) return undefined;
  const portable = win32.join(installLayout.gitDir(installRoot), "bin", "bash.exe");
  if (!exists(portable)) return undefined;
  const systemRoots = [env["ProgramFiles"], env["ProgramFiles(x86)"]].filter((v): v is string => !!v);
  const hasSystemGit = systemRoots.some((root) => exists(win32.join(root, "Git", "bin", "bash.exe")));
  return hasSystemGit ? undefined : portable;
}

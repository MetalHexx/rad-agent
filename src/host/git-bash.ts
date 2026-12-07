import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { installLayout } from "../layout.js";

export interface GitBashInput {
  /** Reads ProgramFiles, ProgramFiles(x86) and the PATH key (any casing). */
  env: NodeJS.ProcessEnv;
  installRoot?: string;
  /** "shellPath" from `<agentDir>/settings.json`. */
  shellPathSetting?: string;
  exists?: (p: string) => boolean;
  gitShellPath?: (gitExe: string) => string | undefined;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

function defaultGitShellPath(gitExe: string): string | undefined {
  const result = spawnSync(gitExe, ["var", "GIT_SHELL_PATH"], { timeout: 5000, windowsHide: true, encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.trim() || undefined;
}

/**
 * Finds Git Bash specifically. A `bash.exe` found on PATH (WSL launcher, WindowsApps alias, MSYS2)
 * never counts. All path handling is win32-style whatever the host platform, so it is testable anywhere.
 */
export function findGitBash(input: GitBashInput): string | undefined {
  const { env, installRoot, shellPathSetting, exists = existsSync, gitShellPath = defaultGitShellPath } = input;

  if (shellPathSetting) return shellPathSetting;

  const candidates = [envValue(env, "ProgramFiles"), envValue(env, "ProgramFiles(x86)")]
    .filter((root): root is string => !!root)
    .map((root) => win32.join(root, "Git", "bin", "bash.exe"));
  if (installRoot) candidates.push(win32.join(installLayout.gitDir(installRoot), "bin", "bash.exe"));
  for (const candidate of candidates) if (exists(candidate)) return candidate;

  const dirs = (envValue(env, "PATH") ?? "")
    .split(";")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const dir of dirs) {
    const gitExe = win32.join(dir, "git.exe");
    if (!exists(gitExe)) continue;
    const reported = gitShellPath(gitExe);
    if (!reported) return undefined;
    const shell = win32.normalize(reported);
    if (!shell.toLowerCase().endsWith("\\usr\\bin\\sh.exe")) return undefined;
    const bash = win32.join(win32.dirname(win32.dirname(win32.dirname(shell))), "bin", "bash.exe");
    return exists(bash) ? bash : undefined;
  }
  return undefined;
}

/** Reads `shellPath` from a pi settings file; a missing or invalid file means no setting. */
export function readShellPathSetting(settingsFile: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsFile, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = (parsed as Record<string, unknown>)["shellPath"];
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

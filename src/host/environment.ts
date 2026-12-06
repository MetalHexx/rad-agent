import { posix, win32 } from "node:path";
import { buildLayout, type RunningBuild } from "../layout.js";

export interface EnvironmentInput {
  env: NodeJS.ProcessEnv;
  stateDir: string;
  platform: NodeJS.Platform;
  /** Present when running from a self-contained build. */
  build?: RunningBuild;
  /** `<installRoot>/git/cmd`, passed only on win32 when that directory exists. */
  gitCmdDir?: string;
}

export interface EnvironmentPlan {
  set: Record<string, string>;
  unset: string[];
}

const INHERITED_PI_VARS = ["PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR", "PI_SELF_UPDATE_COMMAND"];

/** The PATH key as it exists in `env` (Windows uses `Path`), defaulting to `PATH`. */
export function findPathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * Plans the environment pi needs to run as this product: its own agent folder, no update prompts,
 * no inherited personal-pi levers, and the Node, bundled-tools and Git directories appended (never prepended) to PATH.
 */
export function planPiEnvironment(input: EnvironmentInput): EnvironmentPlan {
  const { env, stateDir, platform, build, gitCmdDir } = input;
  const win = platform === "win32";
  const set: Record<string, string> = {
    PI_CODING_AGENT_DIR: (win ? win32 : posix).join(stateDir, "agent"),
    PI_SKIP_VERSION_CHECK: "1",
    PI_CODING_AGENT: "true",
    AI_AGENT: "pi",
  };

  const additions = [
    build ? buildLayout.nodeBinDir(build.root, platform) : undefined,
    build ? buildLayout.toolsDir(build.root, platform) : undefined,
    gitCmdDir,
  ];
  const pathKey = findPathKey(env);
  const delimiter = win ? ";" : ":";
  const entries = (env[pathKey] ?? "").split(delimiter).filter(Boolean);
  const present = new Set(entries.map((e) => (win ? e.toLowerCase() : e)));
  let changed = false;
  for (const add of additions) {
    if (!add || present.has(win ? add.toLowerCase() : add)) continue;
    entries.push(add);
    present.add(win ? add.toLowerCase() : add);
    changed = true;
  }
  if (changed) set[pathKey] = entries.join(delimiter);

  return { set, unset: [...INHERITED_PI_VARS] };
}

export function applyEnvironmentPlan(plan: EnvironmentPlan, env: NodeJS.ProcessEnv = process.env): void {
  for (const key of plan.unset) delete env[key];
  for (const [key, value] of Object.entries(plan.set)) env[key] = value;
}

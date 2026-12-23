import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { FetchLike } from "../../github/client.js";
import type { RunCommand } from "../../github/run.js";
import type { Product } from "../../product.js";
import { builtinDir } from "../../settings/index.js";
import { blocksCommand } from "../../team/guard.js";
import { TEAM, loadTeamSettings, readSeen } from "../../team/settings.js";
import { guardWords } from "../../team/words.js";
import { WORK } from "../../work/words.js";
import { registerTeamCommand } from "./command.js";

export interface TeamExtensionOptions {
  product: Product;
  stateDir: string;
  /** `process.env` itself, not a copy: credentials and git are read at each call. */
  env: NodeJS.ProcessEnv;
  /** `githubApiBaseUrl(process.env)`. */
  githubApi: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  fetch?: FetchLike;
  run?: RunCommand;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the person has `/work` right now: either built-in can be switched off, and both register the guard. */
function hasWork(pi: ExtensionAPI): boolean {
  try {
    return pi.getCommands().some((command) => command.source === "extension" && command.name === WORK);
  } catch {
    return false;
  }
}

/**
 * Stops an agent shell command that would take a person's decision in the shared repo. The connected repo is read from
 * `settings.json` at each call, so connecting in the middle of a session counts at once. An error in here lets the
 * command through: pi would otherwise block every command.
 */
export function registerTeamGuard(pi: ExtensionAPI, dir: string): void {
  pi.on("tool_call", (event, ctx) => {
    try {
      const input: Record<string, unknown> = event.input;
      const command = input["command"];
      if (typeof command !== "string") return undefined;
      const { repo } = loadTeamSettings(dir);
      if (repo === undefined) return undefined;
      const mainBranch = readSeen(dir, repo)?.mainBranch ?? "main";
      return blocksCommand(command, { repo, mainBranch, cwd: ctx.cwd }) ? { block: true, reason: guardWords(hasWork(pi)) } : undefined;
    } catch {
      return undefined;
    }
  });
}

/**
 * The `team` built-in: `/team` connects a repo or shows and changes who is on the team, and the guard stops agent
 * commands that would take a person's decision in the shared repo. It adds no tool and no prompt text.
 */
export function createTeamExtension(o: TeamExtensionOptions): ExtensionFactory {
  return (pi) => {
    const dir = builtinDir(o.stateDir, TEAM);
    registerTeamCommand(pi, {
      product: o.product,
      dir,
      env: o.env,
      githubApi: o.githubApi,
      now: o.now ?? (() => new Date()),
      sleep: o.sleep ?? defaultSleep,
      ...(o.fetch ? { fetch: o.fetch } : {}),
      ...(o.run ? { run: o.run } : {}),
    });
    registerTeamGuard(pi, dir);
  };
}

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRepoName } from "../github/address.js";
import { loadSettings, type SettingsSpec } from "../settings/index.js";

/** The built-in extension's name and its folder name under `<state>/builtin/`. */
export const TEAM = "team";

export const teamSettingsSpec: SettingsSpec = {
  repo: {
    description: "The GitHub repo your team shares, written owner/name. Leave it out to work on your own.",
    expects: "a GitHub repo written owner/name",
    default: undefined,
    schema: { type: "string", pattern: "^[A-Za-z0-9-]+/(?!\\.{1,2}$)[A-Za-z0-9._-]+$" },
    accepts: (value) => typeof value === "string" && isRepoName(value),
  },
};

/** The person's team settings from `dir`; no `repo` means not connected. Never throws. */
export function loadTeamSettings(dir: string): { repo?: string; problems: string[] } {
  const { values, problems } = loadSettings(dir, teamSettingsSpec);
  return { ...(typeof values.repo === "string" ? { repo: values.repo } : {}), problems };
}

/** What the last successful look at the shared repo said. Only for text that may be out of date, never for a decision. */
export interface Seen {
  repo: string;
  login: string;
  productOwner: boolean;
  mainBranch: string;
}

const SEEN_FILE = "seen.json";

/** What was last seen of `repo` (ignoring case); undefined when there is no record, it is unreadable, or it is about another repo. */
export function readSeen(dir: string, repo: string): Seen | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, SEEN_FILE), "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const seen = value as Record<string, unknown>;
    if (
      typeof seen.repo !== "string" ||
      seen.repo.toLowerCase() !== repo.toLowerCase() ||
      typeof seen.login !== "string" ||
      typeof seen.productOwner !== "boolean" ||
      typeof seen.mainBranch !== "string" ||
      seen.mainBranch === ""
    ) {
      return undefined;
    }
    return { repo: seen.repo, login: seen.login, productOwner: seen.productOwner, mainBranch: seen.mainBranch };
  } catch {
    return undefined;
  }
}

/** Records what was just seen. Never throws: a record that cannot be written only means the next text is less current. */
export function writeSeen(dir: string, seen: Seen): void {
  const file = join(dir, SEEN_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(seen, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {
    // `force` only forgives a missing file: where a folder of the path is a file, Linux and macOS still throw.
    try {
      rmSync(tmp, { force: true });
    } catch {}
  }
}

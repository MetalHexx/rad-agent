import { readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export interface GitLocation {
  /** The working folder: the one holding `.git`. */
  root: string;
  gitDir: string;
  /** The shared git directory: `gitDir` itself, or the main repository's for a worktree. */
  commonDir: string;
  worktree: boolean;
  /** The main checkout's folder, when `commonDir` is a `.git` folder. */
  mainCheckout?: string;
  /** Every `url` of every `[remote "name"]` section in `commonDir/config`, in file order. */
  remotes: Array<{ name: string; url: string }>;
}

const MAX_LEVELS = 64;

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

const kindOf = (path: string): "dir" | "file" | undefined => {
  try {
    const stats = statSync(path);
    return stats.isDirectory() ? "dir" : stats.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
};

/** A config value: optional double quotes, `\` escapes, and a `#` or `;` outside quotes starting a comment. */
function configValue(text: string): string {
  const raw = text.trimStart();
  let value = "";
  let quoted = false;
  let pendingSpace = "";
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]!;
    if (char === "\\" && i + 1 < raw.length) {
      const next = raw[(i += 1)]!;
      value += pendingSpace + (next === "n" ? "\n" : next === "t" ? "\t" : next);
      pendingSpace = "";
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === "#" || char === ";")) {
      break;
    } else if (!quoted && (char === " " || char === "\t")) {
      pendingSpace += char;
    } else {
      value += pendingSpace + char;
      pendingSpace = "";
    }
  }
  return value + (quoted ? pendingSpace : "");
}

const SECTION = /^\s*\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/;
const KEY_VALUE = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*=(.*)$/;

/** The remote urls in a git config, in order. `include`, `includeIf` and `insteadOf` are not followed. */
function parseRemotes(config: string): Array<{ name: string; url: string }> {
  const remotes: Array<{ name: string; url: string }> = [];
  let remote: string | undefined;
  for (const line of config.split(/\r?\n/)) {
    let text = line;
    const section = SECTION.exec(text);
    if (section) {
      const name = section[1]!.toLowerCase();
      if (name === "remote" && section[2] !== undefined) remote = section[2].replace(/\\(.)/g, "$1");
      else if (name.startsWith("remote.")) remote = section[1]!.slice("remote.".length);
      else remote = undefined;
      text = section[3]!;
    }
    const pair = remote === undefined ? undefined : KEY_VALUE.exec(text);
    if (remote !== undefined && pair && pair[1]!.toLowerCase() === "url") {
      const url = configValue(pair[2]!);
      if (url) remotes.push({ name: remote, url });
    }
  }
  return remotes;
}

/**
 * Finds the git repository a folder is in from files alone, so no repo hook can run. Walks up to the first `.git`:
 * a folder is the repository; a file points at a worktree's or submodule's git directory. A worktree is told by its
 * `commondir`. Unreadable files give no location or no remotes, never a throw.
 */
export function findGitLocation(cwd: string): GitLocation | undefined {
  let dir = resolve(cwd);
  for (let level = 0; level < MAX_LEVELS; level += 1) {
    const dotGit = resolve(dir, ".git");
    const kind = kindOf(dotGit);
    if (kind) return kind === "dir" ? locate(dir, dotGit) : locateFromFile(dir, dotGit);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

function locateFromFile(root: string, dotGit: string): GitLocation | undefined {
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? "");
  return pointer ? locate(root, resolve(dirname(dotGit), pointer[1]!)) : undefined;
}

function locate(root: string, gitDir: string): GitLocation {
  const common = readText(resolve(gitDir, "commondir"))?.trim();
  const commonDir = common ? resolve(gitDir, common) : gitDir;
  const location: GitLocation = {
    root,
    gitDir,
    commonDir,
    worktree: Boolean(common),
    remotes: parseRemotes(readText(resolve(commonDir, "config")) ?? ""),
  };
  if (basename(commonDir) === ".git") location.mainCheckout = dirname(commonDir);
  return location;
}

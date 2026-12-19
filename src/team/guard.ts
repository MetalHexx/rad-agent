import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { findGitLocation } from "../registry/location.js";
import { remoteIdentity } from "../registry/identity.js";
import { GUARD_WORDS } from "./words.js";

export { GUARD_WORDS };

export interface GuardScope {
  /** The shared repo, `owner/name`. */
  repo: string;
  mainBranch: string;
  /** The folder the agent's commands run in. */
  cwd: string;
}

interface State {
  /** Where the next command runs; undefined when a `cd` went somewhere this cannot follow. */
  cwd: string | undefined;
  vars: Map<string, string>;
}

const MAX_DEPTH = 5;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["{", "}", "!", "if", "then", "elif", "else", "while", "until", "do", "time", "exec", "command", "builtin", "nohup", "sudo", "env", "timeout", "nice"]);
const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const HTTP_TOOLS = new Set(["curl", "wget", "invoke-restmethod", "irm", "invoke-webrequest", "iwr"]);
const CD_COMMANDS = new Set(["cd", "chdir", "pushd", "set-location", "sl"]);

// ---- reading the command ------------------------------------------------------------------------------------------

/** The index of the `)` closing the `(` at `open`, or the end of the text. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === "'" || char === '"') {
      const end = text.indexOf(char, i + 1);
      if (end === -1) return text.length;
      i = end;
    } else if (char === "(") depth += 1;
    else if (char === ")" && (depth -= 1) === 0) return i;
  }
  return text.length;
}

function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}" && (depth -= 1) === 0) return i;
  }
  return text.length;
}

/**
 * Splits a command at `&&`, `||`, `;`, `|`, `&` and line ends into simple commands of words (quotes removed), and
 * collects the text of every substitution to be read as commands of their own. A here-document's lines are skipped.
 */
function parseShell(text: string): { commands: string[][]; nested: string[] } {
  const commands: string[][] = [];
  const nested: string[] = [];
  const heredocs: Array<{ delimiter: string; strip: boolean }> = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const endWord = (): void => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const take = (raw: string): void => {
    word += raw;
    inWord = true;
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    const next = text[i + 1];
    if (char === "'") {
      const end = text.indexOf("'", i + 1);
      take(text.slice(i + 1, end === -1 ? text.length : end));
      i = end === -1 ? text.length : end + 1;
    } else if (char === '"') {
      inWord = true;
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < text.length && '"\\$`'.includes(text[i + 1]!)) {
          word += text[i + 1];
          i += 2;
        } else if (text[i] === "$" && text[i + 1] === "(") {
          const end = closingParen(text, i + 1);
          nested.push(text.slice(i + 2, end));
          word += text.slice(i, end + 1);
          i = end + 1;
        } else if (text[i] === "`" && text.indexOf("`", i + 1) !== -1) {
          const end = text.indexOf("`", i + 1);
          nested.push(text.slice(i + 1, end));
          word += text.slice(i, end + 1);
          i = end + 1;
        } else {
          word += text[i];
          i += 1;
        }
      }
      i += 1;
    } else if (char === "\\" && next === "\n") {
      i += 2;
    } else if (char === "\\" && next !== undefined && "\"'$&|;<>() `\\".includes(next)) {
      take(next);
      i += 2;
    } else if ((char === "$" || char === "<" || char === ">") && next === "(") {
      const end = closingParen(text, i + 1);
      nested.push(text.slice(i + 2, end));
      take(text.slice(i, end + 1));
      i = end + 1;
    } else if ((char === "$" || char === "@") && next === "{") {
      const end = closingBrace(text, i + 1);
      take(text.slice(i, end + 1));
      i = end + 1;
    } else if (char === "`" && text.indexOf("`", i + 1) !== -1) {
      const end = text.indexOf("`", i + 1);
      nested.push(text.slice(i + 1, end));
      take(text.slice(i, end + 1));
      i = end + 1;
    } else if (char === "#" && !inWord) {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (char === "<" && next === "<" && text[i + 2] !== "<") {
      const found = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()]+))/.exec(text.slice(i));
      if (found) {
        heredocs.push({ delimiter: found[2] ?? found[3] ?? found[4] ?? "", strip: found[1] === "-" });
        i += found[0].length;
      } else i += 2;
    } else if (char === "\n") {
      endCommand();
      i += 1;
      for (const doc of heredocs.splice(0)) {
        while (i < text.length) {
          const end = text.indexOf("\n", i);
          const line = text.slice(i, end === -1 ? text.length : end);
          i = end === -1 ? text.length : end + 1;
          if ((doc.strip ? line.replace(/^\t+/, "") : line).replace(/\r$/, "") === doc.delimiter) break;
        }
      }
    } else if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
      endCommand();
      i += 2;
    } else if (char === "&" && (/[<>]$/.test(word) || next === ">")) {
      take(char);
      i += 1;
    } else if (char === ";" || char === "|" || char === "&" || char === "(" || char === ")") {
      endCommand();
      i += 1;
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
      i += 1;
    } else {
      take(char);
      i += 1;
    }
  }
  endCommand();
  return { commands, nested };
}

const REDIRECT = /^\d*(?:>>?|<|>&|&>|>\|)(.*)$/;

/** The words without redirections and their targets. */
function withoutRedirects(words: string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const found = REDIRECT.exec(words[i]!);
    if (!found) kept.push(words[i]!);
    else if (found[1] === "") i += 1;
  }
  return kept;
}

function expand(word: string, vars: Map<string, string>): string {
  return word.replace(/\$\{?(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (whole, name: string) => vars.get(name) ?? whole);
}

// ---- who the target is --------------------------------------------------------------------------------------------

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function namesRepo(texts: readonly string[], repo: string): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9._-])${escaped(repo)}(?:\\.git)?(?![A-Za-z0-9_-])`, "i");
  return texts.some((text) => pattern.test(text));
}

const PLACEHOLDER = /[{}:]/;

/** The `owner/name` an address, an API path or a plain `owner/name` points at, lower case. */
function identitiesIn(text: string): string[] {
  const found: string[] = [];
  const add = (owner: string | undefined, name: string | undefined): void => {
    if (owner === undefined || name === undefined) return;
    const identity = `${owner}/${name.replace(/\.git$/i, "")}`.toLowerCase();
    if (!PLACEHOLDER.test(identity)) found.push(identity);
  };
  for (const match of text.matchAll(/github\.com[/:]([^/\s'"]+)\/([^/\s?#'"]+)/gi)) add(match[1], match[2]);
  for (const match of text.matchAll(/(?:^|\/)repos\/([^/\s]+)\/([^/\s?#]+)/gi)) add(match[1], match[2]);
  return found;
}

const repoValue = (value: string): string[] => (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(value) ? [value.toLowerCase()] : identitiesIn(value));

function cwdIsClone(cwd: string | undefined, scope: GuardScope): boolean {
  if (cwd === undefined) return false;
  return (findGitLocation(cwd)?.remotes ?? []).some((remote) => remoteIdentity(remote.url) === scope.repo.toLowerCase());
}

/** Shared when the command names the repo; otherwise, when it names no other repo, when the folder is a clone of it. */
function targetsShared(texts: readonly string[], explicit: readonly string[], state: State, scope: GuardScope): boolean {
  if (namesRepo(texts, scope.repo)) return true;
  return explicit.length === 0 && cwdIsClone(state.cwd, scope);
}

function resolveDir(from: string | undefined, dir: string | undefined): string | undefined {
  if (dir === undefined || dir === "-" || dir.includes("$")) return undefined;
  let target = dir === "~" || dir.startsWith("~/") || dir.startsWith("~\\") ? join(homedir(), dir.slice(1)) : dir;
  if (process.platform === "win32") target = target.replace(/^\/([A-Za-z])(?=\/|$)/, "$1:");
  if (!isAbsolute(target) && from === undefined) return undefined;
  return resolve(from ?? "", target);
}

// ---- arguments ----------------------------------------------------------------------------------------------------

interface Args {
  flags: Array<{ name: string; value?: string }>;
  positional: string[];
}

/**
 * Splits arguments into flags and positionals. A flag in `valued` takes the next word (or the text after `=`, or, for a
 * short flag, the text attached to it). A long name (and a PowerShell parameter) is compared in lower case, a one-letter
 * flag as typed, because `-F` and `-f` are different flags.
 */
function parseArgs(args: readonly string[], valued: ReadonlySet<string>): Args {
  const flags: Args["flags"] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("-") || arg === "-") {
      positional.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const typed = equals === -1 ? arg : arg.slice(0, equals);
    const name = typed.length > 2 ? typed.toLowerCase() : typed;
    if (equals !== -1) flags.push({ name, value: arg.slice(equals + 1) });
    else if (valued.has(name)) flags.push({ name, ...(i + 1 < args.length ? { value: args[(i += 1)]! } : {}) });
    else if (/^-[A-Za-z]./.test(arg) && valued.has(arg.slice(0, 2))) flags.push({ name: arg.slice(0, 2), value: arg.slice(2) });
    else flags.push({ name });
  }
  return { flags, positional };
}

const flagValues = (args: Args, ...names: string[]): string[] =>
  args.flags.filter((flag) => names.includes(flag.name) && flag.value !== undefined).map((flag) => flag.value!);
const hasFlag = (args: Args, ...names: string[]): boolean => args.flags.some((flag) => names.includes(flag.name));

// ---- HTTP calls (gh api, curl, wget, PowerShell) --------------------------------------------------------------------

interface Http {
  method: string;
  path: string;
  fields: Map<string, string>;
  body: string;
  /** The body comes from a file or stdin, which this cannot read. */
  opaque: boolean;
}

const GRAPHQL_WRITES = /\b(?:mergePullRequest|closePullRequest|enablePullRequestAutoMerge|mergeBranch|updateRef|updateRefs|createCommitOnBranch)\b/;

function fieldsOfBody(body: string): Map<string, string> {
  const fields = new Map<string, string>();
  const text = body.trim();
  if (text.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") fields.set(key, String(value));
      }
    } catch {
      // Not JSON: no fields.
    }
    return fields;
  }
  for (const [key, value] of new URLSearchParams(text)) fields.set(key, value);
  return fields;
}

/** Whether an HTTP call to the shared repo's API changes what only a person may: merges, closes, approvals, the main branch. */
function blocksHttp(call: Http, mainBranch: string): boolean {
  if (/^(?:GET|HEAD)$/.test(call.method)) return false;
  const path = call.path
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "")
    .replace(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?=\/)/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  const text = `${call.fields.get("query") ?? ""}\n${call.body}`;
  if (/^graphql$/i.test(path)) {
    if (call.opaque) return false;
    return GRAPHQL_WRITES.test(text) || (/\bAPPROVE\b/.test(text) && /review/i.test(text));
  }
  const rest = /^(?:api\/v3\/)?repos\/[^/]+\/[^/]+\/(.*)$/i.exec(path)?.[1];
  if (rest === undefined) return false;
  const approving = call.fields.get("event")?.toUpperCase() === "APPROVE" || /"event"\s*:\s*"APPROVE"/i.test(call.body);
  const closing = call.fields.get("state")?.toLowerCase() === "closed";
  if (/^pulls\/\d+\/merge$/i.test(rest) || /^merges$/i.test(rest)) return true;
  if (/^(?:pulls|issues)\/\d+$/i.test(rest)) return closing;
  if (/^pulls\/\d+\/reviews$/i.test(rest)) return approving || call.opaque;
  if (/^pulls\/\d+\/reviews\/\d+\/events$/i.test(rest)) return approving;
  if (/^git\/refs$/i.test(rest)) return /^(?:refs\/)?heads\/(.*)$/.exec(call.fields.get("ref") ?? "")?.[1] === mainBranch;
  const ref = /^git\/refs\/heads\/(.+)$/i.exec(rest)?.[1];
  if (ref !== undefined) return decodeURIComponent(ref) === mainBranch;
  if (/^contents\/./i.test(rest) && /^(?:PUT|DELETE)$/.test(call.method)) {
    const branch = call.fields.get("branch");
    return branch === undefined ? !call.opaque : branch === mainBranch;
  }
  return false;
}

const GH_VALUED = new Set(["-R", "--repo", "-b", "--body", "-t", "--subject", "-f", "-F", "--field", "--raw-field", "-X", "--method", "-H", "--header", "-A", "--author-email", "--input", "--jq", "-q", "--template", "--hostname", "--cache", "--preview", "--match-head-commit", "--base", "--head", "--body-file"]);

function analyseGh(words: readonly string[], env: Map<string, string>, state: State, scope: GuardScope): boolean {
  const args = parseArgs(words, GH_VALUED);
  const repoFlags = flagValues(args, "-R", "--repo");
  const explicit = [...repoFlags, env.get("GH_REPO") ?? state.vars.get("GH_REPO") ?? ""].filter((value) => value !== "").flatMap(repoValue);
  const [group, sub] = args.positional;
  const texts = [...words, ...env.values(), state.vars.get("GH_REPO") ?? ""];
  const names = (more: readonly string[]): readonly string[] => [...explicit, ...more.flatMap(identitiesIn)];

  if (group === "pr") {
    const blocked = sub === "merge" || sub === "close" || (sub === "review" && hasFlag(args, "--approve", "-a"));
    return blocked && targetsShared(texts, names(args.positional), state, scope);
  }
  if (group !== "api" || sub === undefined) return false;

  const fields = new Map<string, string>();
  for (const pair of flagValues(args, "-f", "-F", "--field", "--raw-field")) {
    const at = pair.indexOf("=");
    if (at !== -1) fields.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const opaque = hasFlag(args, "--input") || [...fields.values()].some((value) => value.startsWith("@"));
  const method = (flagValues(args, "-X", "--method")[0] ?? (fields.size > 0 || opaque ? "POST" : "GET")).toUpperCase();
  const call: Http = { method, path: sub, fields, body: "", opaque };
  const owner = fields.get("owner");
  const name = fields.get("name");
  const queryNames = owner !== undefined && name !== undefined ? [`${owner}/${name}`] : [];
  return blocksHttp(call, scope.mainBranch) && targetsShared([...texts, ...queryNames], [...names([sub]), ...queryNames.flatMap(repoValue)], state, scope);
}

const CURL_VALUED = new Set(["-X", "--request", "-H", "--header", "-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json", "-F", "--form", "-u", "--user", "-o", "--output", "-A", "--user-agent", "-e", "--referer", "-b", "-c", "--url", "-w", "-m", "--max-time", "--connect-timeout", "--retry", "-x", "--proxy", "-T", "--upload-file", "-K"]);
const WGET_VALUED = new Set(["-o", "-O", "--header", "--method", "--post-data", "--body-data", "--post-file", "--body-file", "-U", "-e", "--user", "--password", "--output-document", "--output-file"]);
const POWERSHELL_VALUED = new Set(["-uri", "-method", "-body", "-headers", "-contenttype", "-outfile", "-credential", "-authentication", "-token", "-useragent", "-timeoutsec", "-infile", "-proxy", "-maximumredirection", "-websession", "-sessionvariable"]);

function analyseHttpTool(program: string, words: readonly string[], env: Map<string, string>, state: State, scope: GuardScope): boolean {
  const valued = program === "curl" ? CURL_VALUED : program === "wget" ? WGET_VALUED : POWERSHELL_VALUED;
  const args = parseArgs(words, valued);
  const url = flagValues(args, "-uri", "--url")[0] ?? args.positional.find((word) => /^https?:\/\//i.test(word)) ?? args.positional[0];
  if (url === undefined) return false;
  const pieces = flagValues(args, "-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json", "-F", "--form", "--post-data", "--body-data", "-body");
  const opaque = pieces.some((piece) => piece.startsWith("@")) || hasFlag(args, "--post-file", "--body-file", "-T", "--upload-file", "-infile");
  const explicitMethod = flagValues(args, "-X", "--request", "--method", "-method")[0];
  const implied = pieces.length > 0 || opaque ? "POST" : "GET";
  const body = pieces.join("&");
  const call: Http = { method: (explicitMethod ?? implied).toUpperCase(), path: url, fields: fieldsOfBody(body), body, opaque };
  return blocksHttp(call, scope.mainBranch) && targetsShared([...words, ...env.values()], identitiesIn(url), state, scope);
}

// ---- git push -------------------------------------------------------------------------------------------------------

const PUSH_VALUED = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

function currentBranch(cwd: string | undefined): string | undefined {
  const gitDir = cwd === undefined ? undefined : findGitLocation(cwd)?.gitDir;
  if (gitDir === undefined) return undefined;
  try {
    return /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(readFileSync(join(gitDir, "HEAD"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

function analyseGit(words: readonly string[], env: Map<string, string>, state: State, scope: GuardScope): boolean {
  let cwd = state.cwd;
  let i = 0;
  for (; i < words.length; i += 1) {
    const word = words[i]!;
    if (word === "-C") cwd = resolveDir(cwd, words[(i += 1)]);
    else if (word === "-c" || word === "--git-dir" || word === "--work-tree" || word === "--namespace") i += 1;
    else if (!word.startsWith("-")) break;
  }
  if (words[i] !== "push") return false;

  const args = parseArgs(words.slice(i + 1), PUSH_VALUED);
  const repoFlag = flagValues(args, "--repo")[0];
  const remote = repoFlag ?? args.positional[0];
  const refspecs = repoFlag === undefined ? args.positional.slice(1) : args.positional;
  const location = cwd === undefined ? undefined : findGitLocation(cwd);
  const remotes = location?.remotes ?? [];
  const chosen = remote === undefined ? (remotes.find((r) => r.name === "origin") ?? remotes[0]) : remotes.find((r) => r.name === remote);
  const identity = chosen ? remoteIdentity(chosen.url) : remote === undefined ? undefined : remoteIdentity(remote);
  const shared = namesRepo([...words, ...env.values()], scope.repo) || identity === scope.repo.toLowerCase();
  if (!shared) return false;

  if (hasFlag(args, "--all", "--mirror")) return true;
  const branch = currentBranch(cwd);
  if (refspecs.length === 0) return branch === scope.mainBranch;
  return refspecs.some((refspec) => {
    const target = (refspec.includes(":") ? refspec.slice(refspec.lastIndexOf(":") + 1) : refspec).replace(/^\+/, "").replace(/^refs\/heads\//, "");
    return (target === "HEAD" || target === "@" ? branch : target) === scope.mainBranch;
  });
}

// ---- walking the command --------------------------------------------------------------------------------------------

const XARGS_VALUED = new Set(["-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a"]);

/** The script a shell is told to run, or undefined. */
function scriptOf(program: string, words: readonly string[]): string | undefined {
  if (POSIX_SHELLS.has(program)) {
    const at = words.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word));
    return at === -1 ? undefined : words[at + 1];
  }
  if (POWERSHELLS.has(program)) {
    const at = words.findIndex((word) => /^-c(?:ommand(?:withargs)?)?$/i.test(word));
    return at === -1 || at + 1 >= words.length ? undefined : words.slice(at + 1).join(" ");
  }
  if (program === "cmd") {
    const at = words.findIndex((word) => /^\/[ck]$/i.test(word));
    return at === -1 || at + 1 >= words.length ? undefined : words.slice(at + 1).join(" ");
  }
  return undefined;
}

function scan(text: string, scope: GuardScope, state: State, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const { commands, nested } = parseShell(text);
  const inner = (script: string): boolean => scan(script, scope, { cwd: state.cwd, vars: new Map(state.vars) }, depth + 1);
  if (nested.some(inner)) return true;
  return commands.some((command) => simple(withoutRedirects(command), scope, state, depth));
}

function simple(raw: string[], scope: GuardScope, state: State, depth: number): boolean {
  if (raw.length === 0) return false;
  if (/^\$(?:env:)?[A-Za-z_][A-Za-z0-9_]*$/.test(raw[0]!) && raw[1] === "=") {
    state.vars.set(raw[0]!.replace(/^\$(?:env:)?/, ""), expand(raw[2] ?? "", state.vars));
    return false;
  }
  let words = raw.map((word) => expand(word, state.vars));
  const env = new Map<string, string>();
  while (words[0] !== undefined && ASSIGNMENT.test(words[0])) {
    const at = words[0].indexOf("=");
    env.set(words[0].slice(0, at), words[0].slice(at + 1));
    words = words.slice(1);
  }
  if (words.length === 0) {
    for (const [name, value] of env) state.vars.set(name, value);
    return false;
  }
  if (words[0] === "export") {
    for (const word of words.slice(1)) if (ASSIGNMENT.test(word)) state.vars.set(word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1));
    return false;
  }
  while (words[0] !== undefined && WRAPPERS.has(programOf(words[0]))) {
    const wrapper = programOf(words[0]);
    words = words.slice(1);
    while (words[0] !== undefined && (words[0].startsWith("-") || ASSIGNMENT.test(words[0]))) {
      if (ASSIGNMENT.test(words[0])) env.set(words[0].slice(0, words[0].indexOf("=")), words[0].slice(words[0].indexOf("=") + 1));
      words = words.slice(1);
    }
    if (wrapper === "timeout") words = words.slice(1);
  }
  if (words.length === 0) return false;

  const program = programOf(words[0]!);
  const args = words.slice(1);
  const inner = (script: string): boolean => scan(script, scope, { cwd: state.cwd, vars: new Map([...state.vars, ...env]) }, depth + 1);

  if (CD_COMMANDS.has(program)) {
    state.cwd = resolveDir(state.cwd, args.find((word) => !/^-[A-Za-z]+$/.test(word)));
    return false;
  }
  if (program === "gh") return analyseGh(args, env, state, scope);
  if (program === "git") return analyseGit(args, env, state, scope);
  if (HTTP_TOOLS.has(program)) return analyseHttpTool(program, args, env, state, scope);
  if (program === "eval") return inner(args.join(" "));
  if (program === "xargs") {
    let at = 0;
    while (args[at]?.startsWith("-")) at += XARGS_VALUED.has(args[at]!) ? 2 : 1;
    return at < args.length && simple(args.slice(at), scope, { cwd: state.cwd, vars: new Map(state.vars) }, depth + 1);
  }
  const script = scriptOf(program, args);
  return script !== undefined && inner(script);
}

function programOf(word: string): string {
  return basename(word.replace(/\\/g, "/")).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
}

/**
 * Whether a shell command would change what only a person may decide, in the shared repo: merging or closing a pull
 * request, approving one, or writing to the main branch. It reads the command and the folder's git files; it never
 * runs anything and never throws. A command it cannot follow is let through: this stops accidents, not a determined
 * agent, and the documents say so.
 */
export function blocksCommand(command: string, scope: GuardScope): boolean {
  try {
    return scan(command, scope, { cwd: scope.cwd, vars: new Map() }, 0);
  } catch {
    return false;
  }
}

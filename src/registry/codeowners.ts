import { sanitizeRegistryText } from "./text.js";

/** Where GitHub looks for CODEOWNERS, in its order. */
export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

/** One CODEOWNERS line: a path pattern and the owners it names (possibly none). */
export interface Rule {
  pattern: string;
  owners: string[];
}

const MAX_PATTERN = 200;
const MAX_LISTED = 5;
const MAX_OWNER = 80;

/** GitHub's documented CODEOWNERS subset: no `!` negation and no `[...]` ranges, so those lines are dropped. */
export function parseCodeowners(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const tokens = line.split(/\s+/);
    const first = tokens[0]!;
    const pattern = first.startsWith("\\#") ? first.slice(1) : first;
    if (pattern.startsWith("!") || pattern.includes("[") || pattern.length > MAX_PATTERN) continue;
    const owners: string[] = [];
    for (const token of tokens.slice(1)) {
      if (token.startsWith("#")) break;
      owners.push(token);
    }
    rules.push({ pattern, owners });
  }
  return rules;
}

const escapeRegex = (text: string): string => text.replace(/[.+^${}()|[\]\\]/g, "\\$&");

/** One path segment: `**` is any run of characters, `*` a run within the segment, `?` one character. */
function segmentRegex(segment: string): string {
  let out = "";
  for (let i = 0; i < segment.length; i += 1) {
    const char = segment[i]!;
    if (char === "*") {
      const start = i;
      while (segment[i + 1] === "*") i += 1;
      out += i > start ? ".*" : "[^/]*";
    } else if (char === "?") out += "[^/]";
    else out += escapeRegex(char);
  }
  return out;
}

interface Matcher {
  regex: RegExp;
  /** Also matches a file inside a directory the pattern names. */
  inside: boolean;
  /** Only matches directories (the pattern ended in `/`). */
  directoryOnly: boolean;
}

function compile(pattern: string): Matcher {
  const directoryOnly = pattern.endsWith("/");
  const trimmed = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
  const anchored = pattern.startsWith("/") || trimmed.includes("/");
  const segments: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "**" && segments[segments.length - 1] === "**") continue;
    segments.push(segment);
  }
  let body = "";
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === "**") body += last ? ".*" : "(?:.*/)?";
    else body += segmentRegex(segment) + (last ? "" : "/");
  });
  const lastSegment = segments[segments.length - 1] ?? "";
  return {
    regex: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}$`),
    inside: directoryOnly || !/[*?]/.test(lastSegment),
    directoryOnly,
  };
}

const cache = new Map<string, Matcher>();
function compiled(pattern: string): Matcher {
  let matcher = cache.get(pattern);
  if (!matcher) {
    matcher = compile(pattern);
    cache.set(pattern, matcher);
  }
  return matcher;
}

function matches(matcher: Matcher, path: string): boolean {
  const parts = path.split("/");
  if (matcher.inside || matcher.directoryOnly) {
    for (let i = 1; i < parts.length; i += 1) if (matcher.regex.test(parts.slice(0, i).join("/"))) return true;
  }
  return !matcher.directoryOnly && matcher.regex.test(path);
}

/**
 * The owners of `path` (posix, repo-relative, case-sensitive): the last matching rule wins. `undefined` means no
 * rule matched; `[]` means one matched and names no owner. A trailing-`*` pattern such as `docs/*` stops at one
 * level, as GitHub documents.
 */
export function ownersOf(rules: Rule[], path: string): string[] | undefined {
  let found: string[] | undefined;
  for (const rule of rules) if (matches(compiled(rule.pattern), path)) found = rule.owners;
  return found;
}

export interface Who {
  login: string;
  teamMember(team: string): Promise<"member" | "unconfirmed">;
}

export interface FileOwnership {
  path: string;
  owners: string[];
  result: "owned" | "not-owned" | "unconfirmed" | "no-owner";
}

export interface Ownership {
  /** Every file is owned by the person or has no owner. */
  ownsAll: boolean;
  files: FileOwnership[];
  /** Owners of the files the person does not own or could not be confirmed to own. */
  reviewers: string[];
  /** The owners that could not be confirmed: teams not confirmed, and emails. */
  unconfirmed: string[];
}

const TEAM_OWNER = /^@([^/\s]+\/[^/\s]+)$/;

const addOnce = (list: string[], value: string): void => {
  if (!list.some((item) => item.toLowerCase() === value.toLowerCase())) list.push(value);
};

/** Whether `who` owns each of `files` under `codeowners` (the file's text, or `undefined` when the repo has none). */
export async function ownershipOf(codeowners: string | undefined, files: string[], who: Who): Promise<Ownership> {
  const rules = codeowners === undefined ? [] : parseCodeowners(codeowners);
  const me = `@${who.login}`.toLowerCase();
  const teams = new Map<string, Promise<"member" | "unconfirmed">>();
  const membership = (team: string): Promise<"member" | "unconfirmed"> => {
    const key = team.toLowerCase();
    let answer = teams.get(key);
    if (!answer) {
      answer = who.teamMember(team);
      teams.set(key, answer);
    }
    return answer;
  };

  const results: FileOwnership[] = [];
  const reviewers: string[] = [];
  const unconfirmed: string[] = [];
  for (const path of files) {
    const owners = ownersOf(rules, path) ?? [];
    if (owners.length === 0) {
      results.push({ path, owners, result: "no-owner" });
      continue;
    }
    let owned = owners.some((owner) => owner.toLowerCase() === me);
    const doubtful: string[] = [];
    for (const owner of owners) {
      if (owned) break;
      const team = TEAM_OWNER.exec(owner)?.[1];
      if (team !== undefined) {
        if ((await membership(team)) === "member") owned = true;
        else doubtful.push(owner);
      } else if (!owner.startsWith("@")) doubtful.push(owner);
    }
    if (owned) {
      results.push({ path, owners, result: "owned" });
      continue;
    }
    const result = doubtful.length > 0 ? "unconfirmed" : "not-owned";
    results.push({ path, owners, result });
    for (const owner of owners) addOnce(reviewers, owner);
    for (const owner of doubtful) addOnce(unconfirmed, owner);
  }
  return { ownsAll: results.every((file) => file.result === "owned" || file.result === "no-owner"), files: results, reviewers, unconfirmed };
}

function listed(owners: string[]): string {
  const shown = owners.slice(0, MAX_LISTED).map((owner) => sanitizeRegistryText(owner, MAX_OWNER));
  const more = owners.length > MAX_LISTED ? ` and ${owners.length - MAX_LISTED} more` : "";
  return shown.join(", ") + more;
}

/** One or two plain sentences for the person; the owners are sanitized and at most five are named. */
export function ownershipWords(o: Ownership): string {
  if (o.ownsAll) return "You own every file this change touches.";
  const notOwned = o.files.filter((file) => file.result === "not-owned");
  const sentences: string[] = [];
  if (notOwned.length > 0) {
    const owners: string[] = [];
    for (const file of notOwned) for (const owner of file.owners) addOnce(owners, owner);
    sentences.push(
      `You don't own every file this change touches: ${listed(owners)} ${owners.length === 1 ? "reviews" : "review"} ${notOwned.length} of them.`,
    );
  }
  if (o.unconfirmed.length > 0) {
    sentences.push(`Ownership couldn't be confirmed for ${listed(o.unconfirmed)}, so count on ${o.unconfirmed.length === 1 ? "its" : "their"} review.`);
  }
  return sentences.join(" ");
}

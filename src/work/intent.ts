import { isLogin } from "../github/address.js";
import { withoutInvisible } from "../github/text.js";
import { yamlScalar } from "../registry/fragment.js";
import { itemsOf, keysIn, readFlowList, readScalar, splitFacts, type Key } from "../team/fields.js";
import { isDay } from "./id.js";

/** An intent's document: the facts at the top between `---` lines, then the text. */
export interface Intent {
  version: number;
  title: string;
  askedBy?: string;
  date?: string;
  domains: string[];
  body: string;
}

const SUPPORTED_VERSION = 1;
const MAX_TITLE = 200;
const MAX_DOMAIN = 60;
const MAX_DOMAINS = 20;
/** The entries this code writes and reads. Any other is a team's own. */
export const KNOWN: readonly string[] = ["version", "title", "asked_by", "date", "domains"];

/** One short line: nothing invisible, whitespace collapsed, capped. */
function oneLine(text: string, max: number): string {
  return [...withoutInvisible(text).replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();
}

/** A title as it is written in the document and on the pull request: one line. */
export const cleanTitle = (text: string): string => oneLine(text, MAX_TITLE);

/** Domains as they are written: one line each, no repeats (ignoring case), none empty. */
export function cleanDomains(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    const domain = oneLine(entry, MAX_DOMAIN);
    if (domain === "" || seen.has(domain.toLowerCase())) continue;
    seen.add(domain.toLowerCase());
    out.push(domain);
    if (out.length === MAX_DOMAINS) break;
  }
  return out;
}

/** A heading's text without its optional closing run of `#` (which must follow a blank). Written out, not a pattern, so a long line is read in one pass. */
function withoutClosing(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end -= 1;
  if (end === text.length || (end > 0 && text[end - 1] !== " " && text[end - 1] !== "\t")) return text;
  return text.slice(0, end).trimEnd();
}

/** The text of the first heading outside a code fence, or undefined. */
function firstHeading(body: string): string | undefined {
  let fence: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker[0]!;
      else if (marker[0] === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const opening = /^ {0,3}#{1,6}[ \t]+/.exec(line);
    if (opening === null) continue;
    const heading = withoutClosing(line.slice(opening[0].length).trimEnd());
    if (heading !== "") return heading;
  }
  return undefined;
}

function factKeys(facts: string[]): Key[] {
  const keys = keysIn(facts, 0, facts.length);
  return keys.ok ? keys.keys : [];
}

const single = (key: Key | undefined): string | undefined => (key && key.end === key.line + 1 ? readScalar(key.rest) : undefined);

function readDomains(facts: string[], key: Key | undefined): string[] {
  if (!key) return [];
  if (key.rest !== "") {
    const list = readFlowList(key.rest);
    const one = list === undefined ? single(key) : undefined;
    return cleanDomains(list ?? (one === undefined ? [] : [one]));
  }
  const items = itemsOf(facts, key);
  if (!items.ok) return [];
  return cleanDomains(items.items.flatMap((item) => (item.end === item.line + 1 ? [readScalar(item.rest) ?? ""] : [])));
}

/**
 * Reads a document. People edit these files on GitHub, so a missing or broken fact is never an error: a title falls
 * back to the first heading, anything else to nothing, and no section is required. Undefined only when there is no
 * title to be found.
 */
export function readIntent(text: string): Intent | undefined {
  const { facts, body } = splitFacts(text);
  const keys = factKeys(facts);
  const find = (name: string): Key | undefined => keys.find((key) => key.key === name);
  const rest = body.replace(/^(?:[ \t]*\r?\n)+/, "");
  const title = cleanTitle(single(find("title")) ?? firstHeading(rest) ?? "");
  if (title === "") return undefined;
  const version = single(find("version"));
  const asked = single(find("asked_by"))?.replace(/^@/, "");
  const date = single(find("date"));
  return {
    version: version !== undefined && /^\d+$/.test(version) ? Number(version) : SUPPORTED_VERSION,
    title,
    ...(asked !== undefined && isLogin(asked) ? { askedBy: asked } : {}),
    ...(date !== undefined && isDay(date) ? { date } : {}),
    domains: readDomains(facts, find("domains")),
    body: rest,
  };
}

const flowItem = (value: string): string => {
  const scalar = yamlScalar(value);
  return scalar === value && /[,[\]{}]/.test(value) ? JSON.stringify(value) : scalar;
};

/** The lines of the facts a person may have put in `previous`: ours by name, everything else in order. */
function earlierFacts(previous: string | undefined): { known: Map<string, string[]>; other: string[] } {
  const known = new Map<string, string[]>();
  const other: string[] = [];
  if (previous === undefined) return { known, other };
  const { facts } = splitFacts(previous);
  for (const key of factKeys(facts)) {
    const lines = facts.slice(key.line, key.end);
    if (!KNOWN.includes(key.key)) other.push(...lines);
    else if (!known.has(key.key)) known.set(key.key, lines);
  }
  return { known, other };
}

/**
 * `text` without the copies of the top block that open it, one after the other. The agent is shown the whole document
 * and may save it back whole, but `writeIntent` writes the top block itself, from the title, the domains and the
 * document it replaces: what a copy says is never used, so a copy only stands twice. A block counts only when the facts
 * reader takes it for one; a rule and prose, a `---` further down and lines that are not facts stay as they are.
 */
export function withoutTopBlock(text: string): string {
  let rest = text;
  for (;;) {
    const { facts, body } = splitFacts(rest.replace(/^(?:[ \t]*\r?\n)+/, ""));
    const keys = keysIn(facts, 0, facts.length);
    if (!keys.ok || keys.keys.length === 0) return rest;
    rest = body;
  }
}

/**
 * The document for `i`. Facts of `previous` that this code does not know are kept as they were, and so are the
 * author and the date when `i` carries none (a person's own line is never dropped for being unreadable).
 */
export function writeIntent(i: Intent, previous?: string): string {
  const earlier = earlierFacts(previous);
  const lines = ["---", `version: ${i.version}`, `title: ${yamlScalar(cleanTitle(i.title))}`];
  const domains = cleanDomains(i.domains);
  if (i.askedBy !== undefined) lines.push(`asked_by: ${yamlScalar(i.askedBy)}`);
  else lines.push(...(earlier.known.get("asked_by") ?? []));
  if (i.date !== undefined) lines.push(`date: ${isDay(i.date) ? i.date : yamlScalar(i.date)}`);
  else lines.push(...(earlier.known.get("date") ?? []));
  if (domains.length > 0) lines.push(`domains: [${domains.map(flowItem).join(", ")}]`);
  lines.push(...earlier.other, "---");
  const body = withoutTopBlock(i.body).replace(/^(?:[ \t]*\r?\n)+/, "");
  return `${lines.join("\n")}\n${body === "" ? "" : `\n${body.endsWith("\n") ? body : `${body}\n`}`}`;
}

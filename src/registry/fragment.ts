/**
 * Text edits to one registry domain file, for the YAML subset the registry's fragment schema allows and its real files
 * use. An edit replaces, inserts or deletes only the lines it owns and leaves every other byte alone (comments, order,
 * indentation, line endings, the trailing newline). Anything outside the subset is refused, never guessed at.
 *
 * Vocabulary: a field's *extent* is its own line plus the lines that belong to its value (block scalars, continuation
 * lines, list items); an entry's extent is its key line plus its fields' extents. Blank and comment lines after the
 * last line of an extent are separators, not part of it.
 */
import type { DomainDraft, RepoEdit, RepoFields } from "./checks.js";

export interface Outline {
  repos: string[];
  /** `kind` is the group's plain `kind:` value. */
  groups: Array<{ name: string; kind?: string; members: string[]; uses: string[] }>;
}
export type EditResult = { ok: true; text: string } | { ok: false; problem: string };

type SectionName = "repos" | "repo_groups" | "parents";
type ListInfo =
  | { style: "flow"; items: Array<{ raw: string; value: string }>; tail: string }
  | { style: "block"; items: Array<{ line: number; value: string }>; itemIndent: number };

interface Field {
  key: string;
  /** The key as written, quotes included. */
  keyText: string;
  indent: number;
  line: number;
  /** One past the last line of the extent. */
  end: number;
  /** The line from the value's first character on. */
  rest: string;
  valueCol: number;
  list?: ListInfo;
}
interface Entry {
  key: string;
  line: number;
  end: number;
  fields: Field[];
}
interface Section {
  name: SectionName;
  line: number;
  /** The value is the flow mapping `{}`. */
  flow: boolean;
  entries: Entry[];
  entryIndent?: number;
  fieldIndent?: number;
}
interface Doc {
  lines: string[];
  eol: "\n" | "\r\n";
  finalNewline: boolean;
  sections: Section[];
}

/** A construct outside the supported subset, at a 0-based line. Never escapes this module. */
class Unsupported extends Error {
  constructor(readonly line: number) {
    super("unsupported YAML");
  }
}

const TOP_KEY = /^(repos|repo_groups|parents):(?:[ \t]*(\{[ \t]*\}))?(?:[ \t]+#.*|[ \t]*)$/;
const LIST_FIELDS = new Set(["members", "uses"]);
const REPO_KEYS: Array<[keyof RepoEdit, string]> = [
  ["remote", "remote"],
  ["github", "github"],
  ["defaultBranch", "default_branch"],
  ["description", "description"],
];
const COMMENT_TAIL = /^(?:[ \t]*|[ \t]+#.*)$/;

const isBlank = (line: string): boolean => /^[ \t]*$/.test(line);
const isComment = (line: string): boolean => /^ *#/.test(line);
const indentOf = (line: string): number => line.search(/[^ ]|$/);
const pad = (width: number): string => " ".repeat(width);
const unsupported = (path: string, line: number): string =>
  `${path} line ${line + 1} uses YAML this editor doesn't handle; make this change by hand`;

// ---- reading -------------------------------------------------------------------------------------------------------

function splitLines(text: string): Pick<Doc, "lines" | "eol" | "finalNewline"> {
  const parts = text.split("\n");
  const finalNewline = text === "" || parts[parts.length - 1] === "";
  if (parts[parts.length - 1] === "") parts.pop();
  const terminated = finalNewline ? parts.length : parts.length - 1;
  const crlf = parts.slice(0, terminated).map((part) => part.endsWith("\r"));
  const eol = crlf.some(Boolean) ? "\r\n" : "\n";
  const mixed = crlf.findIndex((flag) => flag !== crlf[0]);
  if (mixed !== -1) throw new Unsupported(mixed);
  const lines = parts.map((part, index) => (eol === "\r\n" && index < terminated ? part.slice(0, -1) : part));
  const stray = lines.findIndex((line) => line.includes("\r"));
  if (stray !== -1) throw new Unsupported(stray);
  return { lines, eol, finalNewline };
}

/** A quoted scalar starting at `at`: its value and the index after the closing quote. */
function readQuoted(text: string, at: number): { value: string; end: number } | undefined {
  if (text[at] === "'") {
    let value = "";
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] !== "'") value += text[i];
      else if (text[i + 1] === "'") {
        value += "'";
        i++;
      } else return { value, end: i + 1 };
    }
    return undefined;
  }
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') {
      try {
        return { value: JSON.parse(text.slice(at, i + 1)) as string, end: i + 1 };
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** A mapping key (plain or quoted) and the column where its value starts, or `undefined` when the line is not `key:`. */
function readKey(content: string): { key: string; keyText: string; valueCol: number } | undefined {
  if (content.startsWith('"') || content.startsWith("'")) {
    const quoted = readQuoted(content, 0);
    const colon = quoted ? /^[ \t]*:(?=[ \t]|$)[ \t]*/.exec(content.slice(quoted.end)) : null;
    if (!quoted || !colon) return undefined;
    return { key: quoted.value, keyText: content.slice(0, quoted.end), valueCol: quoted.end + colon[0].length };
  }
  const plain = /^([^\s#:'"[\]{}&*!|>%@`,?-](?:[^:#]*[^\s:#])?)[ \t]*:(?=[ \t]|$)[ \t]*/.exec(content);
  return plain ? { key: plain[1]!, keyText: plain[1]!, valueCol: plain[0].length } : undefined;
}

/** A single-line scalar value: quoted, or plain with any trailing comment cut. */
function readScalar(text: string): string | undefined {
  if (text.startsWith('"') || text.startsWith("'")) {
    const quoted = readQuoted(text, 0);
    return quoted && COMMENT_TAIL.test(text.slice(quoted.end)) ? quoted.value : undefined;
  }
  if (/^[|>[{&*!#]/.test(text)) return undefined;
  const cut = text.search(/[ \t]#/);
  const value = (cut === -1 ? text : text.slice(0, cut)).trim();
  return value === "" ? undefined : value;
}

/** A block list item's value. A plain item that reads as a mapping or a nested list is not a scalar. */
function readItem(text: string): string | undefined {
  const value = readScalar(text);
  if (value === undefined) return undefined;
  if (!text.startsWith('"') && !text.startsWith("'") && (/:(?:\s|$)/.test(value) || /^(?:-(?:\s|$)|\?)/.test(value))) {
    return undefined;
  }
  return value;
}

function readFlowList(rest: string): { items: Array<{ raw: string; value: string }>; tail: string } | undefined {
  const items: Array<{ raw: string; value: string }> = [];
  let i = 1;
  const skip = (): void => {
    while (rest[i] === " " || rest[i] === "\t") i++;
  };
  for (;;) {
    skip();
    if (rest[i] === "]") {
      const tail = rest.slice(i + 1);
      return COMMENT_TAIL.test(tail) ? { items, tail } : undefined;
    }
    if (rest[i] === undefined) return undefined;
    let raw: string;
    let value: string;
    if (rest[i] === '"' || rest[i] === "'") {
      const quoted = readQuoted(rest, i);
      if (!quoted) return undefined;
      raw = rest.slice(i, quoted.end);
      value = quoted.value;
      i = quoted.end;
    } else {
      let j = i;
      while (j < rest.length && rest[j] !== "," && rest[j] !== "]") j++;
      raw = rest.slice(i, j).trimEnd();
      if (raw === "" || /^[&*!|>[{#?%@`-]/.test(raw) || /[[{]|:(?:\s|$)|\s#/.test(raw)) return undefined;
      value = raw;
      i = j;
    }
    items.push({ raw, value });
    skip();
    if (rest[i] === ",") i++;
    else if (rest[i] !== "]") return undefined;
  }
}

function readList(lines: string[], field: Field): ListInfo {
  if (field.rest.startsWith("[")) {
    const flow = readFlowList(field.rest);
    if (!flow || field.end !== field.line + 1) throw new Unsupported(field.line);
    return { style: "flow", items: flow.items, tail: flow.tail };
  }
  if (field.rest.trim() !== "" && !field.rest.startsWith("#")) throw new Unsupported(field.line);
  const items: Array<{ line: number; value: string }> = [];
  let itemIndent: number | undefined;
  for (let i = field.line + 1; i < field.end; i++) {
    const line = lines[i]!;
    if (isBlank(line) || isComment(line)) continue;
    const indent = indentOf(line);
    const item = /^-[ \t]+(.+)$/.exec(line.slice(indent));
    const value = item ? readItem(item[1]!) : undefined;
    itemIndent ??= indent;
    if (value === undefined || indent !== itemIndent) throw new Unsupported(i);
    items.push({ line: i, value });
  }
  return { style: "block", items, itemIndent: itemIndent ?? field.indent + 2 };
}

/** One past the last line of a field's extent. */
function extentEnd(lines: string[], start: number, indent: number, isList: boolean, limit: number): number {
  let last = start + 1;
  for (let i = start + 1; i < limit; i++) {
    const line = lines[i]!;
    if (isBlank(line)) continue;
    const here = indentOf(line);
    if (isComment(line)) {
      if (here > indent || (isList && here === indent)) continue;
      break;
    }
    if (here > indent || (isList && here === indent && /^-(?:[ \t]|$)/.test(line.slice(here)))) last = i + 1;
    else break;
  }
  return last;
}

function parseSection(lines: string[], section: Section, limit: number): void {
  if (section.flow) {
    for (let i = section.line + 1; i < limit; i++) if (!isBlank(lines[i]!) && !isComment(lines[i]!)) throw new Unsupported(i);
    return;
  }
  const isGroups = section.name === "repo_groups";
  const entryKeys = new Set<string>();
  let i = section.line + 1;
  while (i < limit) {
    const line = lines[i]!;
    if (isBlank(line) || isComment(line)) {
      i++;
      continue;
    }
    const indent = indentOf(line);
    section.entryIndent ??= indent;
    const head = readKey(line.slice(indent));
    if (indent !== section.entryIndent || !head || entryKeys.has(head.key)) throw new Unsupported(i);
    entryKeys.add(head.key);
    const rest = line.slice(indent + head.valueCol);
    const entry: Entry = { key: head.key, line: i, end: i + 1, fields: [] };

    if (section.name === "parents") {
      if (/^[&*!{]/.test(rest)) throw new Unsupported(i);
      entry.end = extentEnd(lines, i, indent, false, limit);
    } else {
      if (rest.trim() !== "" && !rest.startsWith("#")) throw new Unsupported(i);
      const fieldKeys = new Set<string>();
      let j = i + 1;
      while (j < limit) {
        const fieldLine = lines[j]!;
        if (isBlank(fieldLine) || isComment(fieldLine)) {
          j++;
          continue;
        }
        const fieldIndent = indentOf(fieldLine);
        if (fieldIndent <= indent) break;
        section.fieldIndent ??= fieldIndent;
        const key = readKey(fieldLine.slice(fieldIndent));
        if (fieldIndent !== section.fieldIndent || !key || fieldKeys.has(key.key)) throw new Unsupported(j);
        fieldKeys.add(key.key);
        const isList = isGroups && LIST_FIELDS.has(key.key);
        const value = fieldLine.slice(fieldIndent + key.valueCol);
        if (/^[&*!{]/.test(value) || (!isList && value.startsWith("["))) throw new Unsupported(j);
        const field: Field = {
          key: key.key,
          keyText: key.keyText,
          indent: fieldIndent,
          line: j,
          end: extentEnd(lines, j, fieldIndent, isList, limit),
          rest: value,
          valueCol: fieldIndent + key.valueCol,
        };
        if (isList) field.list = readList(lines, field);
        entry.fields.push(field);
        entry.end = field.end;
        j = field.end;
      }
    }
    section.entries.push(entry);
    i = entry.end;
  }
}

function parseDoc(text: string): Doc {
  const doc: Doc = { ...splitLines(text), sections: [] };
  const { lines, sections } = doc;
  lines.forEach((line, i) => {
    if (!isBlank(line) && /^ *\t/.test(line)) throw new Unsupported(i);
  });
  lines.forEach((line, i) => {
    if (isBlank(line) || isComment(line)) return;
    if (indentOf(line) > 0) {
      if (sections.length === 0) throw new Unsupported(i);
      return;
    }
    const top = TOP_KEY.exec(line);
    const name = top?.[1] as SectionName | undefined;
    if (!top || !name || sections.some((section) => section.name === name)) throw new Unsupported(i);
    sections.push({ name, line: i, flow: top[2] !== undefined, entries: [] });
  });
  sections.forEach((section, index) => parseSection(lines, section, sections[index + 1]?.line ?? lines.length));
  return doc;
}

const render = (doc: Doc): string =>
  doc.lines.length === 0 ? "" : doc.lines.join(doc.eol) + (doc.finalNewline ? doc.eol : "");

function edit(path: string, text: string, apply: (doc: Doc) => string | undefined): EditResult {
  try {
    const doc = parseDoc(text);
    const problem = apply(doc);
    return problem === undefined ? { ok: true, text: render(doc) } : { ok: false, problem };
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, problem: unsupported(path, error.line) };
    throw error;
  }
}

/** The structure of a domain file, or the problem that stops it being edited safely. */
export function readOutline(path: string, text: string): { ok: true; outline: Outline } | { ok: false; problem: string } {
  try {
    const doc = parseDoc(text);
    const items = (entry: Entry, key: string): string[] =>
      entry.fields.find((field) => field.key === key)?.list?.items.map((item) => item.value) ?? [];
    const groups: Outline["groups"] = (sectionOf(doc, "repo_groups")?.entries ?? []).map((entry) => {
      const kind = readScalar(entry.fields.find((field) => field.key === "kind")?.rest.trim() ?? "");
      return { name: entry.key, ...(kind === undefined ? {} : { kind }), members: items(entry, "members"), uses: items(entry, "uses") };
    });
    return { ok: true, outline: { repos: (sectionOf(doc, "repos")?.entries ?? []).map((entry) => entry.key), groups } };
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, problem: unsupported(path, error.line) };
    throw error;
  }
}

// ---- writing -------------------------------------------------------------------------------------------------------

const PLAIN_START = new Set([..."-?:,[]{}#&*!|>'\"%@`"]);
const YAML_SPECIAL = new Set(["true", "false", "yes", "no", "on", "off", "y", "n", "null", "~"]);
const NUMERIC = /^[-+]?(\.?\d|0x|\.inf|\.nan)/i;
const UNSAFE_CHARACTER = /[\p{Cc}\u2028\u2029\ufeff]/u;

/** `value` as a one-line YAML scalar: plain when that reads back as the same string, double-quoted otherwise. */
export function yamlScalar(value: string): string {
  const plain =
    value !== "" &&
    !/^\s|\s$/.test(value) &&
    !PLAIN_START.has(value[0]!) &&
    !/:\s|\s#/.test(value) &&
    !value.endsWith(":") &&
    !UNSAFE_CHARACTER.test(value) &&
    !YAML_SPECIAL.has(value.toLowerCase()) &&
    !NUMERIC.test(value);
  if (plain) return value;
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** A list item inside `[...]`, where commas and brackets would end a plain scalar. */
function flowItem(value: string): string {
  const scalar = yamlScalar(value);
  return scalar === value && /[,[\]{}]/.test(value) ? JSON.stringify(value) : scalar;
}

const sectionOf = (doc: Doc, name: SectionName): Section | undefined => doc.sections.find((section) => section.name === name);

/** The entry and field indents for a section: its own, else the file's, else 2 and 4. */
function indentsFor(doc: Doc, section: Section | undefined): { entry: number; field: number } {
  const own = doc.sections.filter((s) => s.name !== "parents");
  const withEntries = own.find((s) => s.entryIndent !== undefined);
  const withFields = own.find((s) => s.fieldIndent !== undefined);
  const unit = (withFields?.fieldIndent ?? 4) - (withFields?.entryIndent ?? 2);
  const entry = section?.entryIndent ?? withEntries?.entryIndent ?? 2;
  return { entry, field: section?.fieldIndent ?? entry + unit };
}

function repoBlock(repo: RepoFields, entryIndent: number, fieldIndent: number): string[] {
  const field = (key: string, value: string): string => `${pad(fieldIndent)}${key}: ${yamlScalar(value)}`;
  return [
    `${pad(entryIndent)}${yamlScalar(repo.name)}:`,
    field("remote", repo.remote),
    field("github", repo.github),
    field("default_branch", repo.defaultBranch),
    field("description", repo.description),
  ];
}

const noEntry = (path: string, what: string, name: string): string => `${path} has no ${what} named ${name}`;

/** Whether the file puts a blank line between its last two entries (one entry: the real files do). */
function separatesEntries(lines: string[], entries: Entry[]): boolean {
  if (entries.length < 2) return true;
  const previous = entries[entries.length - 2]!;
  const last = entries[entries.length - 1]!;
  return lines.slice(previous.end, last.line).some(isBlank);
}

/** Adds a repo entry last in `repos:`, creating the section (as a block, or before `repo_groups:`) when needed. */
export function addRepoEntry(path: string, text: string, repo: RepoFields): EditResult {
  return edit(path, text, (doc) => {
    const { lines } = doc;
    const section = sectionOf(doc, "repos");
    if (section?.entries.some((entry) => entry.key === repo.name)) return `${path} already has a repo named ${repo.name}`;
    const indents = indentsFor(doc, section);
    const block = repoBlock(repo, indents.entry, indents.field);

    if (section?.flow) {
      lines.splice(section.line, 1, lines[section.line]!.replace(/[ \t]*\{[ \t]*\}/, ""), ...block);
    } else if (section) {
      const last = section.entries[section.entries.length - 1];
      if (last) lines.splice(last.end, 0, ...(separatesEntries(lines, section.entries) ? [""] : []), ...block);
      else lines.splice(section.line + 1, 0, ...block);
    } else {
      const groups = sectionOf(doc, "repo_groups");
      let at = groups ? groups.line : lines.length;
      if (groups) {
        let above = at;
        while (above > 0 && isComment(lines[above - 1]!)) above--;
        if (above > 0) at = above;
      }
      const lead = at > 0 && !isBlank(lines[at - 1]!) ? [""] : [];
      lines.splice(at, 0, ...lead, "repos:", ...block, ...(groups ? [""] : []));
    }
    return undefined;
  });
}

function setField(path: string, text: string, sectionName: SectionName, name: string, key: string, value: string): EditResult {
  return edit(path, text, (doc) => {
    const section = sectionOf(doc, sectionName);
    const entry = section?.entries.find((candidate) => candidate.key === name);
    if (!entry) return noEntry(path, sectionName === "repos" ? "repo" : "group", name);
    const field = entry.fields.find((candidate) => candidate.key === key);
    const line = (indent: number, keyText: string): string => `${pad(indent)}${keyText}: ${yamlScalar(value)}`;
    if (field) doc.lines.splice(field.line, field.end - field.line, line(field.indent, field.keyText));
    else doc.lines.splice(entry.end, 0, line(indentsFor(doc, section).field, key));
    return undefined;
  });
}

/** Replaces each given field's whole extent with one `<field>: <scalar>` line, adding a missing field at the entry's end. */
export function setRepoFields(path: string, text: string, name: string, fields: RepoEdit): EditResult {
  const wanted = REPO_KEYS.filter(([prop]) => fields[prop] !== undefined);
  if (wanted.length === 0) {
    return edit(path, text, (doc) =>
      sectionOf(doc, "repos")?.entries.some((entry) => entry.key === name) ? undefined : noEntry(path, "repo", name),
    );
  }
  let current = text;
  for (const [prop, key] of wanted) {
    const result = setField(path, current, "repos", name, key, fields[prop]!);
    if (!result.ok) return result;
    current = result.text;
  }
  return { ok: true, text: current };
}

/** Deletes a repo entry, keeping a single blank line between its neighbours and writing `repos: {}` when none is left. */
export function removeRepoEntry(path: string, text: string, name: string): EditResult {
  return edit(path, text, (doc) => {
    const { lines } = doc;
    const section = sectionOf(doc, "repos");
    const entry = section?.entries.find((candidate) => candidate.key === name);
    if (!section || !entry) return noEntry(path, "repo", name);
    const first = entry === section.entries[0] && entry.line === section.line + 1;
    lines.splice(entry.line, entry.end - entry.line);
    if (section.entries.length === 1) {
      lines[section.line] = lines[section.line]!.replace(/^repos:([ \t]+#.*)?[ \t]*$/, (_, comment: string | undefined) => `repos: {}${comment ?? ""}`);
    } else if (entry.line < lines.length && isBlank(lines[entry.line]!) && (isBlank(lines[entry.line - 1]!) || first)) {
      lines.splice(entry.line, 1);
    }
    return undefined;
  });
}

function groupEntry(doc: Doc, group: string): { section: Section; entry: Entry } | undefined {
  const section = sectionOf(doc, "repo_groups");
  const entry = section?.entries.find((candidate) => candidate.key === group);
  return section && entry ? { section, entry } : undefined;
}

function listOf(field: Field): ListInfo {
  if (!field.list) throw new Error(`${field.key} is not a list field`);
  return field.list;
}

/** `members: []  # note` as the bare key line `members:  # note`, ready for a block list below it. */
const bareKeyLine = (prefix: string, tail: string): string => prefix.trimEnd() + (tail.trim() === "" ? "" : tail);

/** Appends an item to a group's `members`; an item already there leaves the text unchanged. */
export function addListItem(path: string, text: string, group: string, field: "members", item: string): EditResult {
  return edit(path, text, (doc) => {
    const { lines } = doc;
    const found = groupEntry(doc, group);
    if (!found) return noEntry(path, "group", group);
    const { section, entry } = found;
    const existing = entry.fields.find((candidate) => candidate.key === field);
    if (!existing) {
      const indent = indentsFor(doc, section).field;
      lines.splice(entry.end, 0, `${pad(indent)}${field}:`, `${pad(indent + 2)}- ${yamlScalar(item)}`);
      return undefined;
    }
    const list = listOf(existing);
    if (list.items.some((candidate) => candidate.value === item)) return undefined;
    const prefix = lines[existing.line]!.slice(0, existing.valueCol);
    if (list.style === "flow" && list.items.length > 0) {
      lines[existing.line] = `${prefix}[${[...list.items.map((candidate) => candidate.raw), flowItem(item)].join(", ")}]${list.tail}`;
    } else if (list.style === "flow") {
      lines.splice(existing.line, 1, bareKeyLine(prefix, list.tail), `${pad(existing.indent + 2)}- ${yamlScalar(item)}`);
    } else {
      const last = list.items[list.items.length - 1];
      lines.splice(last ? last.line + 1 : existing.line + 1, 0, `${pad(list.itemIndent)}- ${yamlScalar(item)}`);
    }
    return undefined;
  });
}

/** Removes every occurrence of an item from a group's list; a list left empty becomes `[]`, an absent item changes nothing. */
export function removeListItem(path: string, text: string, group: string, field: "members" | "uses", item: string): EditResult {
  return edit(path, text, (doc) => {
    const { lines } = doc;
    const found = groupEntry(doc, group);
    if (!found) return noEntry(path, "group", group);
    const existing = found.entry.fields.find((candidate) => candidate.key === field);
    if (!existing) return undefined;
    const list = listOf(existing);
    if (!list.items.some((candidate) => candidate.value === item)) return undefined;
    const prefix = lines[existing.line]!.slice(0, existing.valueCol);
    if (list.style === "flow") {
      const kept = list.items.filter((candidate) => candidate.value !== item);
      lines[existing.line] = `${prefix}[${kept.map((candidate) => candidate.raw).join(", ")}]${list.tail}`;
    } else if (list.items.every((candidate) => candidate.value === item)) {
      const comment = existing.rest.startsWith("#") ? `  ${existing.rest.trimEnd()}` : "";
      lines.splice(existing.line, existing.end - existing.line, `${pad(existing.indent)}${existing.keyText}: []${comment}`);
    } else {
      for (const gone of list.items.filter((candidate) => candidate.value === item).reverse()) lines.splice(gone.line, 1);
    }
    return undefined;
  });
}

/** Sets a group's `description`, replacing the field's whole extent. */
export function setGroupDescription(path: string, text: string, group: string, description: string): EditResult {
  return setField(path, text, "repo_groups", group, "description", description);
}

/** A new domain file: its repos (when any), then the domain group listing them. Indents are 2, 4 and 6. */
export function newDomainFile(domain: DomainDraft, repos: RepoFields[], eol: "\n" | "\r\n" = "\n"): string {
  const lines: string[] = [];
  if (repos.length > 0) {
    repos.forEach((repo, index) => lines.push(...(index > 0 ? [""] : []), ...repoBlock(repo, 2, 4)));
    lines.unshift("repos:");
    lines.push("");
  }
  lines.push("repo_groups:", `  ${yamlScalar(domain.name)}:`, "    kind: domain");
  if (domain.ownerTeam !== undefined) lines.push(`    owner_team: ${yamlScalar(domain.ownerTeam)}`);
  lines.push(`    description: ${yamlScalar(domain.description)}`);
  if (repos.length === 0) lines.push("    members: []");
  else lines.push("    members:", ...repos.map((repo) => `      - ${yamlScalar(repo.name)}`));
  return lines.join(eol) + eol;
}

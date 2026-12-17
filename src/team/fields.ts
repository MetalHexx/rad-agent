/**
 * A small, tolerant reader for the YAML that Rad Agent's own files use: top-level keys and their extents, plain and
 * quoted scalars, `[a, b]` lists, block lists, comments. It takes lines and knows nothing about what they mean.
 * Whatever it does not know it skips by indentation and never judges; a caller refuses only what it needs and cannot read.
 *
 * Lines are 0-based. A key's *extent* is its own line plus the deeper lines that belong to its value; blank and comment
 * lines after the last such line belong to no one, so an insert at `end` lands right after the last real line.
 */

export interface TextLines {
  lines: string[];
  eol: "\n" | "\r\n";
  finalNewline: boolean;
  /** Some lines end in CRLF and some in LF. */
  mixed: boolean;
}

/** Splits text into lines without their endings, remembering what they were so `joinLines` can put them back. */
export function splitLines(text: string): TextLines {
  const parts = text.split("\n");
  const finalNewline = text === "" || parts[parts.length - 1] === "";
  if (parts[parts.length - 1] === "") parts.pop();
  const terminated = finalNewline ? parts.length : parts.length - 1;
  const crlf = parts.slice(0, terminated).map((part) => part.endsWith("\r"));
  return {
    lines: parts.map((part, index) => (index < terminated && part.endsWith("\r") ? part.slice(0, -1) : part)),
    eol: crlf.some(Boolean) ? "\r\n" : "\n",
    finalNewline,
    mixed: crlf.some((flag) => flag !== crlf[0]),
  };
}

export function joinLines(t: Pick<TextLines, "lines" | "eol" | "finalNewline">): string {
  return t.lines.length === 0 ? "" : t.lines.join(t.eol) + (t.finalNewline ? t.eol : "");
}

export interface Key {
  key: string;
  line: number;
  /** One past the last line of the extent. */
  end: number;
  indent: number;
  /** Index of the colon in the key's line. */
  colon: number;
  /** What follows the colon on the key's line, comment removed and trimmed. */
  rest: string;
}
export interface Item {
  line: number;
  end: number;
  /** Where the item's own text starts, after `- `. */
  col: number;
  rest: string;
}
export type Bad = { ok: false; line: number };

const isBlank = (line: string): boolean => /^\s*$/.test(line);
const isContent = (line: string): boolean => !isBlank(line) && !/^\s*#/.test(line);
export const indentOf = (line: string): number => line.search(/[^ ]|$/);
const DASH = /^-(?:[ \t]+|$)/;
const bad = (line: number): Bad => ({ ok: false, line });

/** A quoted scalar starting at `at`: its value and the index after the closing quote. */
function readQuoted(text: string, at: number): { value: string; end: number } | undefined {
  if (text[at] === "'") {
    let value = "";
    for (let i = at + 1; i < text.length; i += 1) {
      if (text[i] !== "'") value += text[i];
      else if (text[i + 1] === "'") {
        value += "'";
        i += 1;
      } else return { value, end: i + 1 };
    }
    return undefined;
  }
  for (let i = at + 1; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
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

/** Where a trailing ` # comment` starts, or -1. A quote opens a quoted scalar only at the start of a value or after `[`, `,` or `{`. */
function commentStart(text: string): number {
  let previous = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if ((char === '"' || char === "'") && (previous === "" || "[,{".includes(previous))) {
      const quoted = readQuoted(text, i);
      if (!quoted) return -1;
      i = quoted.end - 1;
      previous = char;
      continue;
    }
    if (char === "#" && (i === 0 || /\s/.test(text[i - 1]!))) return i;
    if (!/\s/.test(char)) previous = char;
  }
  return -1;
}

/** `text` without a trailing comment, trimmed. */
export function stripComment(text: string): string {
  const at = commentStart(text);
  return (at === -1 ? text : text.slice(0, at)).trim();
}

/** The trailing comment of a line, with the spaces before it, or "". */
export function commentOf(line: string): string {
  const at = commentStart(line);
  if (at === -1) return "";
  return line.slice(line.slice(0, at).trimEnd().length);
}

/** The value of a plain or quoted scalar. Undefined for anything else: a flow value, a block scalar, an alias, text such as `a: b`. */
export function readScalar(text: string): string | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  if (value[0] === '"' || value[0] === "'") {
    const quoted = readQuoted(value, 0);
    return quoted && quoted.end === value.length ? quoted.value : undefined;
  }
  if (/^[[\]{},&*!|>%@`#]/.test(value) || /^[-?:](\s|$)/.test(value) || /:(\s|$)/.test(value)) return undefined;
  return value;
}

/** The items of `[a, 'b', "c"]`, scalars only; undefined when it is not such a list. */
export function readFlowList(text: string): string[] | undefined {
  const value = text.trim();
  if (!value.startsWith("[") || !value.endsWith("]")) return undefined;
  const inner = value.slice(1, -1);
  const items: string[] = [];
  let i = 0;
  for (;;) {
    while (i < inner.length && /\s/.test(inner[i]!)) i += 1;
    if (i >= inner.length) return items;
    let item: string | undefined;
    if (inner[i] === '"' || inner[i] === "'") {
      const quoted = readQuoted(inner, i);
      if (!quoted) return undefined;
      item = quoted.value;
      i = quoted.end;
    } else {
      const stop = inner.indexOf(",", i);
      const raw = inner.slice(i, stop === -1 ? inner.length : stop);
      item = readScalar(raw);
      i += raw.length;
    }
    if (item === undefined) return undefined;
    items.push(item);
    while (i < inner.length && /\s/.test(inner[i]!)) i += 1;
    if (i < inner.length && inner[i] !== ",") return undefined;
    i += 1;
  }
}

function readKey(line: string, indent: number): Pick<Key, "key" | "colon" | "rest"> | undefined {
  const text = line.slice(indent);
  let key: string;
  let colon: number;
  if (text[0] === '"' || text[0] === "'") {
    const quoted = readQuoted(text, 0);
    if (!quoted) return undefined;
    const after = /^[ \t]*:(?:[ \t]|$)/.exec(text.slice(quoted.end));
    if (!after) return undefined;
    key = quoted.value;
    colon = indent + quoted.end + after[0].indexOf(":");
  } else {
    const found = /:(?:[ \t]|$)/.exec(text);
    if (!found) return undefined;
    key = text.slice(0, found.index).trimEnd();
    if (key === "" || /^[?:,[\]{}#&*!|>%@`]/.test(key) || /^-(\s|$)/.test(key)) return undefined;
    colon = indent + found.index;
  }
  return { key, colon, rest: stripComment(line.slice(colon + 1)) };
}

/**
 * The keys of the mapping in lines `[from, to)`, at the indentation of its first line. Deeper lines belong to the key
 * above them. A line at that indentation that is no key (and no `- ` list under an empty key) fails with its line.
 */
export function keysIn(lines: readonly string[], from: number, to: number): { ok: true; keys: Key[] } | Bad {
  const keys: Key[] = [];
  let base = -1;
  let last: Key | undefined;
  let owned = -1;
  for (let i = from; i < to; i += 1) {
    const line = lines[i]!;
    if (!isContent(line)) continue;
    if (base === -1 && /^(?:---|\.\.\.)\s*$/.test(line)) continue;
    const indent = indentOf(line);
    if (base === -1) base = indent;
    if (indent < base) return bad(i);
    if (indent > base) {
      if (!last) return bad(i);
      owned = i;
      continue;
    }
    if (last && last.rest === "" && DASH.test(line.slice(indent))) {
      owned = i;
      continue;
    }
    const read = readKey(line, indent);
    if (!read) return bad(i);
    if (last) last.end = owned + 1;
    last = { ...read, line: i, end: i + 1, indent };
    keys.push(last);
    owned = i;
  }
  if (last) last.end = owned + 1;
  return { ok: true, keys };
}

/** The items of the block list under `key` (whose own value is empty). */
export function itemsOf(lines: readonly string[], key: Key): { ok: true; items: Item[] } | Bad {
  const items: Item[] = [];
  let base = -1;
  let last: Item | undefined;
  let owned = -1;
  for (let i = key.line + 1; i < key.end; i += 1) {
    const line = lines[i]!;
    if (!isContent(line)) continue;
    const indent = indentOf(line);
    if (base === -1) base = indent;
    if (indent < base) return bad(i);
    if (indent > base) {
      if (!last) return bad(i);
      owned = i;
      continue;
    }
    const dash = DASH.exec(line.slice(indent));
    if (!dash) return bad(i);
    if (last) last.end = owned + 1;
    const col = indent + dash[0].length;
    last = { line: i, end: i + 1, col, rest: stripComment(line.slice(col)) };
    items.push(last);
    owned = i;
  }
  if (last) last.end = owned + 1;
  return { ok: true, items };
}

/** The lines with an item's dash blanked, so `keysIn` reads the mapping that starts on the item's own line. Columns do not move. */
export function itemView(lines: readonly string[], item: Item): string[] {
  const view = lines.slice();
  view[item.line] = " ".repeat(item.col) + view[item.line]!.slice(item.col);
  return view;
}

/**
 * The facts at the top of a document, the lines between a first `---` line and the next, and the text after them.
 * A document that does not start with `---`, or never closes it, has no facts and is all body.
 */
export function splitFacts(text: string): { facts: string[]; body: string } {
  const split = splitLines(text.replace(/^\ufeff/, ""));
  const { lines } = split;
  if (lines[0] === undefined || lines[0].trimEnd() !== "---") return { facts: [], body: text };
  const close = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (close === -1) return { facts: [], body: text };
  return { facts: lines.slice(1, close), body: joinLines({ ...split, lines: lines.slice(close + 1) }) };
}

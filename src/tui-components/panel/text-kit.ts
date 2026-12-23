type Style = (text: string) => string;

/** How each part of drawn Markdown is painted. The names are the ones pi's Markdown component asks for. */
export type MarkdownStyles = Record<
  | "heading"
  | "link"
  | "linkUrl"
  | "code"
  | "codeBlock"
  | "codeBlockBorder"
  | "quote"
  | "quoteBorder"
  | "hr"
  | "listBullet"
  | "bold"
  | "italic"
  | "strikethrough"
  | "underline",
  Style
>;

/**
 * The four things the panel needs from a terminal-drawing library, as strings only. The host supplies the real one
 * (pi's); `PLAIN_KIT` is the fallback that needs nothing.
 */
export interface TextKit {
  /** Columns the text takes, ignoring colour codes. */
  width(text: string): number;
  /** The text cut to at most `columns`, colour codes kept whole. */
  cut(text: string, columns: number): string;
  wrap(text: string, columns: number): string[];
  /** The Markdown drawn as lines, every one at most `columns` wide, in the caller's `styles`. */
  markdown(text: string, columns: number, styles: MarkdownStyles): readonly string[];
}

const ESCAPE = /\u001b(?:\[[0-9;:?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/y;

function escapeLength(text: string, at: number): number {
  if (text.charCodeAt(at) !== 0x1b) return 0;
  ESCAPE.lastIndex = at;
  return ESCAPE.exec(text)?.[0].length ?? 0;
}

const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

const ZERO_WIDTH = /^[\p{M}\p{Cf}]$/u;
const EMOJI = /^\p{Emoji_Presentation}$/u;

/** Columns one character takes: 0 for control characters and combining marks, 2 for the common wide ranges and emoji. */
function charWidth(char: string): number {
  const code = char.codePointAt(0)!;
  if (code < 0x300) return code < 0x20 || (code >= 0x7f && code < 0xa0) ? 0 : 1;
  if (ZERO_WIDTH.test(char)) return 0;
  if (WIDE.some(([from, to]) => code >= from && code <= to) || EMOJI.test(char)) return 2;
  return 1;
}

function width(text: string): number {
  let columns = 0;
  for (let i = 0; i < text.length; ) {
    const escape = escapeLength(text, i);
    if (escape > 0) {
      i += escape;
      continue;
    }
    const char = String.fromCodePoint(text.codePointAt(i)!);
    columns += charWidth(char);
    i += char.length;
  }
  return columns;
}

/** Splits at `columns`. With `force`, a first character wider than the room is still taken, so a loop always advances. */
function splitAt(text: string, columns: number, force: boolean): [string, string] {
  let used = 0;
  let head = "";
  let i = 0;
  while (i < text.length) {
    const escape = escapeLength(text, i);
    if (escape > 0) {
      head += text.slice(i, i + escape);
      i += escape;
      continue;
    }
    const char = String.fromCodePoint(text.codePointAt(i)!);
    const next = charWidth(char);
    if (used + next > columns && !(force && used === 0)) break;
    used += next;
    head += char;
    i += char.length;
  }
  return [head, text.slice(i)];
}

function cut(text: string, columns: number): string {
  const [head, rest] = splitAt(text, Math.max(0, columns), false);
  let codes = "";
  for (let i = 0; i < rest.length; ) {
    const escape = escapeLength(rest, i);
    if (escape > 0) {
      codes += rest.slice(i, i + escape);
      i += escape;
    } else i += 1;
  }
  return head + codes;
}

const withoutTabs = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ");

function wrapLine(line: string, columns: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of line.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (width(rest) > columns) {
      if (current !== "") {
        lines.push(current);
        current = "";
      }
      const [head, tail] = splitAt(rest, columns, true);
      lines.push(head);
      rest = tail;
    }
    if (current === "") current = rest;
    else if (width(current) + 1 + width(rest) <= columns) current += ` ${rest}`;
    else {
      lines.push(current);
      current = rest;
    }
  }
  if (current !== "") lines.push(current);
  return lines.length === 0 ? [""] : lines;
}

function wrap(text: string, columns: number): string[] {
  const limit = Math.max(1, columns);
  return withoutTabs(text)
    .split("\n")
    .flatMap((line) => wrapLine(line, limit));
}

/** Plain text only: Markdown is wrapped as its source, so what is written is what shows. Wide characters and emoji count as two columns, combining marks as none. */
export const PLAIN_KIT: TextKit = {
  width,
  cut,
  wrap,
  markdown(text, columns) {
    const limit = Math.max(1, columns);
    return withoutTabs(text)
      .split("\n")
      .flatMap((line) => (width(line) <= limit ? [line] : wrapLine(line, limit)));
  },
};

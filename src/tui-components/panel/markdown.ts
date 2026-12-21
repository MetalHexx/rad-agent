import type { Block } from "./content.js";
import { drawLine } from "./lines.js";
import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

const CODES = /\u001b\[[\d;]*m/g;
/** White space and the characters Markdown is written and drawn with. A backslash is not one: it is drawn as it was written. */
const MARKS = /[\s!-/:-@[\]^_`{-~\u2500-\u257f]+/g;
/** `[address](address)`, which is drawn once. */
const OWN_ADDRESS = /\[([^[\]\n]{1,2000})\]\((?:mailto:)?\1\)/g;
/** `www.address`, which is drawn with the address it leads to beside it. */
const ADDED_ADDRESS = /(www\.[^\s()]+)\s+\(http:\/\/\1\)/g;
/** Stands for marks between two digits, where one that goes missing makes another number: `1*0*0` is no hundred. */
const APART = "\u0001";

/** What a text says: its words and numbers in order, without what they are marked up with. */
const says = (text: string): string =>
  text
    .replace(OWN_ADDRESS, "$1")
    .replace(MARKS, (marks, at: number, whole: string) => (/\d/.test(whole[at - 1] ?? "") && /\d/.test(whole[at + marks.length] ?? "") ? APART : ""));

const COLUMNS = 100;
/** Wide enough that hardly any table wraps its cells, which would mix up the order of its words. */
const TABLE_COLUMNS = 1000;

/**
 * Drawing takes a time that grows far faster than what is nested or marked up: seconds for a few hundred characters
 * written to be slow. No text to read comes near any of these.
 */
const MAX_LENGTH = 50_000;
const MAX_EMPHASIS = 1000;
const NESTED = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))){20}/m;
const isSlow = (text: string): boolean =>
  text.length > MAX_LENGTH || NESTED.test(text) || text.split(/\n[ \t]*\n/).some((part) => (part.match(/[*_]/g) ?? []).length > MAX_EMPHASIS);

/**
 * Whether the drawn text says exactly what its source says. Markdown has many ways to leave something out (the title of
 * a link, a table's extra cells, a definition), and knowing them all is not something to rely on.
 */
function saysAll(look: Look, kit: TextKit, text: string): boolean {
  const drawn = kit.markdown(text, text.includes("|") ? TABLE_COLUMNS : COLUMNS, look.markdown).join("\n");
  return says(drawn.replace(CODES, "").replace(ADDED_ADDRESS, "$1")) === says(text);
}

/** The blocks with every Markdown that can't be drawn, or would lose or gain a word by it, marked to be shown as its source. */
export const checked = (look: Look, kit: TextKit, blocks: readonly Block[]): Block[] =>
  blocks.map((block) => (block.kind === "markdown" && (isSlow(block.text) || !saysAll(look, kit, block.text)) ? { ...block, asSource: true } : block));

const isBlank = (line: string): boolean => line.trim() === "";

/** The lines without the blank ones around them: the space between blocks is the body's to give. */
const withoutBlankEnds = (lines: readonly string[]): string[] => {
  const first = lines.findIndex((line) => !isBlank(line));
  return first === -1 ? [] : lines.slice(first, lines.findLastIndex((line) => !isBlank(line)) + 1);
};

/** Line by line, and as far in as it was written. */
const drawSource = (look: Look, kit: TextKit, text: string, columns: number): string[] =>
  withoutBlankEnds(text.replace(/\t/g, "    ").split("\n")).flatMap((line) =>
    drawLine(look, kit, { indent: line.length - line.trimStart().length, spans: [{ text: line.trim() }] }, columns),
  );

export const drawMarkdown = (look: Look, kit: TextKit, { text, asSource }: Extract<Block, { kind: "markdown" }>, columns: number): string[] =>
  asSource === true ? drawSource(look, kit, text, columns) : withoutBlankEnds(kit.markdown(text, columns, look.markdown)).map((line) => look.drawn(line));

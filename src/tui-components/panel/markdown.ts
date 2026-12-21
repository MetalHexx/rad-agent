import { drawLine } from "./lines.js";
import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

/** Colour codes, white space, and the characters Markdown is written and drawn with. What is left is what a text says. */
const MARKS = /\u001b\[[\d;]*m|[\s!-/:-@[-`{-~\u2500-\u257f]/g;
/** `[address](address)`, which is drawn once. */
const OWN_ADDRESS = /\[([^[\]\n]{1,2000})\]\(\1\)/g;
/** Wide enough that hardly any table wraps its cells, which would mix up the order of its words. */
const COLUMNS = 1000;

const says = (text: string): string => text.replace(MARKS, "");

/**
 * Whether the drawn text says exactly what the source says. Markdown has many ways to leave something out (the title
 * of a link, a table's extra cells, a definition), and knowing them all is not something to rely on.
 */
function saysAll(look: Look, kit: TextKit, text: string): boolean {
  return says(kit.markdown(text, COLUMNS, look.markdown).join("\n")) === says(text.replace(OWN_ADDRESS, "$1"));
}

const isBlank = (line: string): boolean => line.trim() === "";

/** The lines without the blank ones around them: the space between blocks is the body's to give. */
const withoutBlankEnds = (lines: readonly string[]): string[] => {
  const first = lines.findIndex((line) => !isBlank(line));
  return first === -1 ? [] : lines.slice(first, lines.findLastIndex((line) => !isBlank(line)) + 1);
};

/** The source itself, line by line and as far in as it was written. */
const asSource = (look: Look, kit: TextKit, text: string, columns: number): string[] =>
  withoutBlankEnds(text.replace(/\t/g, "    ").split("\n")).flatMap((line) =>
    drawLine(look, kit, { indent: line.length - line.trimStart().length, spans: [{ text: line.trim() }] }, columns),
  );

/** Markdown as painted lines. A text that would lose or gain a word by it is shown as its source, so the person sees every word there is. */
export function drawMarkdown(look: Look, kit: TextKit, text: string, columns: number): string[] {
  return saysAll(look, kit, text) ? withoutBlankEnds(kit.markdown(text, columns, look.markdown)).map((line) => look.drawn(line)) : asSource(look, kit, text, columns);
}

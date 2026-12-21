/** What people wrote, as lines for the panel: clean, each line of theirs one of its own, and nothing drawn as Markdown. */
import type { Line } from "../tui-components/panel/index.js";
import { writtenLines } from "./text.js";

const NUMBERED = /^(\d{1,3}\.) +(\S.*)$/;

const filled = (lines: readonly string[]): string[] => writtenLines(lines).filter((line) => line.trim() !== "");

/** The lines that hold anything, each moved in as far as it was written. */
export const asWritten = (lines: readonly string[]): Line[] =>
  filled(lines).map((line) => ({ indent: line.length - line.trimStart().length, spans: [{ text: line.trim() }] }));

/** The items of a list written as `numbered` (`words.ts`) does, a line each. Undefined when any line of the text is no item: then it is the person's own text. */
export function numberedLines(text: string): Line[] | undefined {
  const lines: Line[] = [];
  for (const line of filled([text])) {
    const [, number, item] = NUMBERED.exec(line) ?? [];
    if (number === undefined || item === undefined) return undefined;
    lines.push({ marker: { text: `${number} `, tone: "quiet" }, spans: [{ text: item.trimEnd() }] });
  }
  return lines.length === 0 ? undefined : lines;
}

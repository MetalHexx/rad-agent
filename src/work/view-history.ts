/**
 * The history of an intent as the panel shows it: newest first, who did something and when, then what they did and what
 * they wrote with it. What counts as one thing is `history.ts`'s to say, and the sentences are in `words.ts`.
 */
import { sameLogin } from "../github/address.js";
import { clean } from "../github/text.js";
import type { Block, Line } from "../tui-components/panel/index.js";
import type { Did, HistoryEntry } from "./history.js";
import * as words from "./words.js";
import { asWritten, movedIn, numberedLines } from "./written.js";

interface Told {
  who: string;
  at: string;
  what: Line[];
}

const line = (text: string): Line => ({ spans: [{ text }] });

/** A comment is only its own words, in quotes that stand outside them. */
const inQuotes = (text: string): Line[] =>
  asWritten([`${text}"`]).map((said, index) => (index === 0 ? { ...said, marker: { text: '"' } } : { ...said, indent: 1 + (said.indent ?? 0) }));

function whatWasDone(entry: HistoryEntry): Line[] {
  const { what, text } = entry;
  if (text === undefined) return [line(words.didLine(entry))];
  if (what === "commented") return inQuotes(text);
  const changes = what === "requested changes" ? numberedLines(text) : undefined;
  if (changes !== undefined) return [line(words.requestedLine(changes.length)), ...movedIn(changes)];
  return [line(words.didLine(entry)), ...movedIn(asWritten([text]))];
}

const isRevisionOf = (entry: HistoryEntry | undefined, again: Did): boolean => entry?.what === "revised" && sameLogin(entry.who, again.who);

/** The entries as they are told, in the order they happened. A revision and the submission right after it, by one person, are one. */
function tell(history: readonly HistoryEntry[]): Told[] {
  const told: Told[] = [];
  history.forEach((entry, index) => {
    const { who, at } = entry;
    if (entry.what === "submitted again" && isRevisionOf(history[index - 1], entry)) told.splice(-1, 1, { who, at, what: [line(words.REVISED_AND_SUBMITTED)] });
    else told.push({ who, at, what: whatWasDone(entry) });
  });
  return told;
}

/** Who and when. An account GitHub no longer knows is nobody to look up, so it isn't marked as a name. */
function byline({ who, at }: Told, viewer: string, now: Date): Line {
  const when = { text: `, ${words.agoWords(at, now)}`, tone: "quiet" as const };
  if (who === words.SOMEONE) return { spans: [{ text: who }, when] };
  return { spans: [{ text: sameLogin(who, viewer) ? words.YOU : clean(who), tone: "info", bold: true }, when] };
}

/** Nothing for a draft. Otherwise it is always there and always last, so a history someone wrote into the text never stands alone. */
export function historyBlocks(history: readonly HistoryEntry[], viewer: string, now: Date): Block[] {
  const told = tell(history);
  if (told.length === 0) return [];
  const entries = told.reverse().map((entry): Block => ({ kind: "lines", lines: [byline(entry, viewer, now), ...entry.what] }));
  return [{ kind: "rule" }, { kind: "heading", text: words.HISTORY }, ...entries];
}

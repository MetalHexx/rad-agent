/**
 * What is different between two versions of an intent: the one comparison, for what the agent is told and for what the
 * person is shown. It returns what changed and no sentence; the words around it are in `words.ts`.
 */
import { splitFacts } from "../team/fields.js";
import { factsBesides, readIntent } from "./intent.js";
import { visibleDocument } from "./text.js";

/** The parts of a document, in the order they are read. A `fact` is any other line at its top but the version. */
const PARTS = ["title", "domain", "fact", "text"] as const;

export interface ChangedLine {
  change: "removed" | "added";
  part: (typeof PARTS)[number];
  /** The line with nothing hidden and its spacing evened out. Out of its place it is text, not Markdown. */
  text: string;
}

/**
 * The lines that were removed and added, in reading order, a removed one before the one that took its place. None when
 * nothing but spacing (or the version number) differs. "rewritten" when too much does to say it line by line.
 */
export type Changes = ChangedLine[] | "rewritten";

/**
 * This bounds the work on any input: finding what two parts start and end with alike is one pass over them, and what
 * is left is compared line by line, in a table of at most this many rows and columns, or not at all.
 */
const MAX_DIFFERING = 400;

type Version = Record<ChangedLine["part"], string[]>;
type Differing = Pick<ChangedLine, "change" | "text">;

/** The lines as a person sees them, without blank ones. */
const linesOf = (text: string): string[] =>
  visibleDocument(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");

/** The title and the domains count as they are read, so neither quotes nor the order of the domains is a difference. */
function versionOf(document: string): Version {
  const intent = readIntent(document);
  return {
    title: linesOf(intent?.title ?? ""),
    domain: linesOf((intent?.domains ?? []).join("\n")).sort(),
    fact: linesOf(factsBesides(document, ["title", "domains"]).join("\n")).filter((line) => !/^version ?:/.test(line)),
    text: linesOf(splitFacts(document).body),
  };
}

/** `lines` without the first `start` and the last `end`. */
const between = (lines: readonly string[], start: number, end: number): string[] => lines.slice(start, lines.length - end);

/** The lines only one of the two has, so that as many as can be are kept; undefined when more than the limit differ on either side. */
function differing(before: readonly string[], now: readonly string[]): Differing[] | undefined {
  const shorter = Math.min(before.length, now.length);
  let start = 0;
  while (start < shorter && before[start] === now[start]) start += 1;
  let end = 0;
  while (end < shorter - start && before.at(-1 - end) === now.at(-1 - end)) end += 1;
  const was = between(before, start, end);
  const is = between(now, start, end);
  if (Math.max(was.length, is.length) > MAX_DIFFERING) return undefined;

  // kept[i][j]: the most lines that can stay the same from was[i] and is[j] on.
  const kept = Array.from({ length: was.length + 1 }, () => new Array<number>(is.length + 1).fill(0));
  for (let i = was.length - 1; i >= 0; i -= 1) {
    for (let j = is.length - 1; j >= 0; j -= 1) {
      kept[i]![j] = was[i] === is[j] ? kept[i + 1]![j + 1]! + 1 : Math.max(kept[i + 1]![j]!, kept[i]![j + 1]!);
    }
  }
  const found: Differing[] = [];
  let [i, j] = [0, 0];
  while (i < was.length || j < is.length) {
    if (i < was.length && j < is.length && was[i] === is[j]) {
      i += 1;
      j += 1;
    } else if (j === is.length || (i < was.length && kept[i + 1]![j]! >= kept[i]![j + 1]!)) {
      found.push({ change: "removed", text: was[i]! });
      i += 1;
    } else {
      found.push({ change: "added", text: is[j]! });
      j += 1;
    }
  }
  return found;
}

/** What changed from one version of an intent's document, `before`, to another, `now`. */
export function changesBetween(before: string, now: string): Changes {
  const [was, is] = [versionOf(before), versionOf(now)];
  const changes: ChangedLine[] = [];
  for (const part of PARTS) {
    const lines = differing(was[part], is[part]);
    if (lines === undefined) return "rewritten";
    changes.push(...lines.map(({ change, text }) => ({ change, part, text })));
  }
  return changes;
}

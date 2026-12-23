/**
 * What stands at the top of an intent's document, told apart from its text. The agent reads every line of it, so the
 * person has to see every line too: this says what the lines hold that the intent as read (`intent.ts`) does not.
 */
import { itemsOf, keysIn, readFlowList, readScalar, splitFacts, type Key } from "../team/fields.js";
import type { Intent } from "./intent.js";
import { agentDocument, flat } from "./text.js";

/** An entry that could be read whole, with nothing beside it: its name, and its value or the items of its list, each one clean line. */
export interface Entry {
  name: string;
  values: string[];
}

/** The lines of one entry, or a line that belongs to none. `entry` is missing when the lines say more than could be read. */
export interface Fact {
  lines: string[];
  entry?: Entry;
}

const isBlank = (line: string): boolean => line.trim() === "";

/** The text as one clean line, or undefined when it held something invisible: then only the line as written says so. */
function clear(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const line = flat(text);
  return line === text.replace(/\s+/g, " ").trim() ? line : undefined;
}

const all = <T>(values: ReadonlyArray<T | undefined>): T[] | undefined => (values.every((value) => value !== undefined) ? (values as T[]) : undefined);

/** The entry at `key`, unless some of its lines would be lost: a comment, a nested or a longer value, or one this reader doesn't know. */
function entryAt(lines: readonly string[], key: Key): Entry | undefined {
  /** What is written from `column` on, when it is all there is: `rest` is the same without its comment. */
  const written = (line: number, column: number, rest: string): string | undefined => (lines[line]!.slice(column).trim() === rest ? rest : undefined);
  const name = clear(key.key);
  const rest = written(key.line, key.colon + 1, key.rest);
  if (name === undefined || rest === undefined) return undefined;

  const below = lines.slice(key.line + 1, key.end).filter((line) => !isBlank(line)).length;
  let values: Array<string | undefined>;
  if (rest !== "") {
    if (below > 0) return undefined;
    values = readFlowList(rest) ?? [readScalar(rest)];
  } else {
    const read = itemsOf(lines, key);
    if (!read.ok || read.items.length !== below) return undefined;
    values = read.items.map((item) => readScalar(written(item.line, item.col, item.rest) ?? ""));
  }
  const clean = all(values.map(clear));
  return clean === undefined ? undefined : { name, values: clean };
}

/** Whether the intent says all of an entry. A version that is a plain number has nothing to tell anyone. */
function isSaid(intent: Pick<Intent, "title" | "domains"> | undefined, { name, values }: Entry): boolean {
  const same = (said: readonly string[]): boolean => said.length === values.length && said.every((value, i) => value === values[i]);
  if (name === "version") return values.length === 1 && /^\d+$/.test(values[0]!);
  if (intent === undefined) return false;
  return name === "title" ? same([intent.title]) : name === "domains" && same(intent.domains);
}

/**
 * A document in its two parts: `facts`, what its top holds besides the title and the domains of `intent` (what
 * `readIntent` made of it), in order, and `body`, the text. Of an entry given twice only the first counts, so the
 * second is a line like any other. Both parts come from the text as the agent reads it, so no line falls between them.
 */
export function partsOf(document: string, intent: Pick<Intent, "title" | "domains"> | undefined): { facts: Fact[]; body: string } {
  const { facts: lines, body } = splitFacts(agentDocument(document));
  const read = keysIn(lines, 0, lines.length);
  const facts: Fact[] = [];
  const names = new Set<string>();
  let at = 0;
  const looseUntil = (end: number): void => {
    for (; at < end; at += 1) if (!isBlank(lines[at]!)) facts.push({ lines: [lines[at]!] });
  };
  for (const key of read.ok ? read.keys : []) {
    looseUntil(key.line);
    at = key.end;
    const entry = names.has(key.key) ? undefined : entryAt(lines, key);
    names.add(key.key);
    if (entry !== undefined && isSaid(intent, entry)) continue;
    facts.push({ lines: lines.slice(key.line, key.end).filter((line) => !isBlank(line)), ...(entry !== undefined ? { entry } : {}) });
  }
  looseUntil(lines.length);
  return { facts, body };
}

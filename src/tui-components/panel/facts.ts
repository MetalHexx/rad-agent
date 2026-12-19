import { oneLine, wrapMax, type Look } from "./frame.js";
import type { TextKit } from "./text-kit.js";

const MAX_TITLE_LINES = 3;
const MAX_FACT_LINES = 2;

/** The title, then the facts. Squeezed, each is cut to one line. */
export function headLines(look: Look, kit: TextKit, o: { title: string; facts: string }, columns: number, squeezed: boolean): string[] {
  const title = squeezed ? [oneLine(kit, o.title, columns)] : wrapMax(kit, o.title.trim(), columns, MAX_TITLE_LINES);
  const facts =
    o.facts.trim() === "" ? [] : squeezed ? [oneLine(kit, o.facts, columns)] : wrapMax(kit, o.facts.trim(), columns, MAX_FACT_LINES);
  return [...title.map((line) => look.title(line)), ...facts.map((line) => look.muted(line))];
}

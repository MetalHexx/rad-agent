import type { Field } from "./content.js";
import { padTo } from "./frame.js";
import { drawLine } from "./lines.js";
import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

/** Two columns need at least this many; in fewer every field has a row of its own. */
const SIDE_BY_SIDE_FROM = 64;
const GAP = 2;
/** The longest label the others line up with. A longer one would push every value away from its own. */
const MAX_LABEL = 18;

/**
 * The fields, in two columns filled row by row with their labels lined up. One that is too long for its half has a row
 * of its own and wraps there: a value is never cut.
 */
export function drawFields(look: Look, kit: TextKit, fields: readonly Field[], columns: number): string[] {
  const sideBySide = columns >= SIDE_BY_SIDE_FROM;
  const half = sideBySide ? Math.floor((columns - GAP) / 2) : columns;
  const longest = Math.min(MAX_LABEL, Math.floor(half / 2) - GAP);
  const aligned = Math.max(0, ...fields.map((field) => kit.width(field.label)).filter((width) => width <= longest));
  const draw = ({ label, value, tone = "plain" }: Field, room: number): string[] => {
    const marker = { text: padTo(kit, label, aligned) + " ".repeat(GAP), tone: "quiet" as const };
    return drawLine(look, kit, { marker, spans: [{ text: value, tone, bold: tone !== "plain" && tone !== "quiet" }] }, room);
  };

  const rows: string[] = [];
  let left: string | undefined;
  for (const field of fields) {
    const cell = sideBySide ? draw(field, half) : [];
    if (cell.length !== 1) {
      if (left !== undefined) rows.push(left);
      left = undefined;
      rows.push(...draw(field, columns));
    } else if (left === undefined) {
      left = cell[0];
    } else {
      rows.push(`${padTo(kit, left, half + GAP)}${cell[0]}`);
      left = undefined;
    }
  }
  return left === undefined ? rows : [...rows, left];
}

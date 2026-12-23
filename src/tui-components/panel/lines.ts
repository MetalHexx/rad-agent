import type { Line, Span } from "./content.js";
import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

const paintSpan = (look: Look, span: Span): string => {
  const text = look.tone(span.tone ?? "plain", span.text);
  return span.bold === true ? look.bold(text) : text;
};

/**
 * The spans as rows of at most `columns`. They are wrapped as one plain text and painted row by row after that, so no
 * colour runs past the end of a row. Wrapping only ever drops white space, so counting the other characters says which
 * span each one came from.
 */
function wrapSpans(look: Look, kit: TextKit, spans: readonly Span[], columns: number): string[] {
  const from = spans.flatMap((span) => [...span.text.replace(/\s/g, "")].map(() => span));
  let next = 0;
  return kit.wrap(spans.map((span) => span.text).join(""), columns).map((row) => {
    const parts: Array<{ span: Span | undefined; text: string }> = [];
    for (const char of row) {
      const last = parts.at(-1);
      const span = /\s/.test(char) ? last?.span : from[next++];
      if (last !== undefined && last.span === span) last.text += char;
      else parts.push({ span, text: char });
    }
    return parts.map(({ span, text }) => paintSpan(look, { ...span, text })).join("");
  });
}

/**
 * One line of the content as painted rows, wrapped to `columns` with the text hanging under itself. A marker that would
 * take more than half the room gets rows of its own, with the text below it.
 */
export function drawLine(look: Look, kit: TextKit, line: Line, columns: number): string[] {
  const { marker, spans } = line;
  const indent = Math.min(line.indent ?? 0, Math.floor(columns / 2));
  const room = columns - indent;
  const hang = marker === undefined ? 0 : kit.width(marker.text);
  if (marker !== undefined && hang > room / 2) {
    return [...drawLine(look, kit, { spans: [marker], indent }, columns), ...drawLine(look, kit, { spans, indent: indent + 2 }, columns)];
  }
  const first = " ".repeat(indent) + (marker === undefined ? "" : paintSpan(look, marker));
  return wrapSpans(look, kit, spans, room - hang).map((row, i) => `${i === 0 ? first : " ".repeat(indent + hang)}${row}`);
}

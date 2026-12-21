import { MESSAGE_MARKS, type Block, type Line, type PanelContent } from "./content.js";

const DASHES = "-".repeat(20);

const lineText = ({ marker, spans, indent = 0 }: Line): string => `${" ".repeat(indent)}${marker?.text ?? ""}${spans.map((span) => span.text).join("")}`;

/** Markdown is someone's own text. Moved in, no line of it can pass for a heading or a rule of the panel's. */
const movedIn = (text: string): string => text.replace(/^(?=.*\S)/gm, "  ");

function blockText(block: Block): string {
  switch (block.kind) {
    case "heading":
      return block.text;
    case "lines":
      return block.lines.map(lineText).join("\n");
    case "markdown":
      return movedIn(block.text.replace(/^(?:[ \t]*\n)+/, "").trimEnd());
    case "rule":
      return DASHES;
  }
}

/**
 * What the panel would show, as plain text, for where there is no screen to draw it on. Markdown is its source. Past
 * `maxBody` characters the body is cut and says how much is left; the title, the message and the fields are always whole.
 */
export function plainText({ title, message, fields, body }: PanelContent, { maxBody = Number.POSITIVE_INFINITY }: { maxBody?: number } = {}): string {
  const head = [title, ...(message === undefined ? [] : [`${MESSAGE_MARKS[message.tone]} ${message.text}`]), ...fields.map(({ label, value }) => `${label}: ${value}`)];
  const text = body.map(blockText).filter((part) => part !== "").join("\n\n");
  const characters = [...text];
  const left = characters.length - maxBody;
  const shown = left <= 0 ? text : `${characters.slice(0, maxBody).join("").trimEnd()}...\n(${left} more characters are not shown here.)`;
  return [head.join("\n"), shown].filter((part) => part !== "").join("\n\n");
}

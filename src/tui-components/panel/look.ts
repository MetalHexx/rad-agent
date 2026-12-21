import type { BrandRole, Painter } from "../brand.js";
import type { Tone } from "./content.js";
import type { MarkdownStyles } from "./text-kit.js";

/**
 * How the panel is painted: the brand's colours on a fill of its own, never pi's theme, whose colours are chosen for
 * the terminal's background and not for this one. With no colour every function here returns its text untouched, bold
 * included, but for the marks around struck-out text.
 */
export interface Look {
  tone(tone: Tone, text: string): string;
  bold(text: string): string;
  /** The panel's frame and rules. */
  edge(text: string): string;
  /** The word on the frame that says what is shown. */
  kind(text: string): string;
  /** A whole row on the panel's own background: the last thing done to it. */
  fill(row: string): string;
  markdown: MarkdownStyles;
  /** A line of drawn Markdown, in the panel's text colour where it has none of its own. */
  drawn(line: string): string;
}

type Style = (text: string) => string;

const ROLES: Record<Exclude<Tone, "quiet">, BrandRole> = { plain: "text", info: "highlight", warn: "accent", good: "primary" };

const between = (on: number, off: number): Style => (text) => `\u001b[${on}m${text}\u001b[${off}m`;
const plain: Style = (text) => text;
const RESET = "\u001b[0m";
const CODES = /\u001b\[[\d;]*m/g;

export function createLook(paint: Painter): Look {
  const colour = paint.mode !== "none";
  const tone = (name: Tone, text: string): string => (name === "quiet" ? paint.quiet(text) : paint.fg(ROLES[name], text));
  const bold: Style = colour ? paint.bold : plain;
  const quiet: Style = paint.quiet;
  const edge: Style = (text) => paint.fg("secondary", text);
  const code: Style = (text) => paint.fg("primary", text);
  return {
    tone,
    bold,
    edge,
    kind: (text) => bold(paint.fg("accent", text)),
    // Without colour nothing here writes a code, but pi's drawing package still resets after a cut and in a table.
    fill: (row) => (colour ? paint.bg("panel", row) : row.replace(CODES, "")),
    markdown: {
      heading: plain,
      bold,
      italic: colour ? between(3, 23) : plain,
      underline: colour ? between(4, 24) : plain,
      // Struck out means "not this". Some terminals draw no line, so the marks stay: it must never read as wanted.
      strikethrough: (text) => quiet(colour ? between(9, 29)(`~~${text}~~`) : `~~${text}~~`),
      link: (text) => paint.fg("highlight", text),
      linkUrl: quiet,
      code,
      codeBlock: code,
      codeBlockBorder: quiet,
      quote: quiet,
      quoteBorder: quiet,
      hr: quiet,
      listBullet: quiet,
    },
    // A wrapped line can end with its bold or italics still on: they end here, before the padding and the frame.
    drawn: (line) => (colour ? tone("plain", `${line}${RESET}`) : line),
  };
}

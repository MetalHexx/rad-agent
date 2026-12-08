import type { Product } from "../product.js";
import { BANNER_WIDTH, bannerFits, renderBanner } from "./banner.js";
import type { Painter } from "./brand.js";
import { wrap } from "./text.js";

interface WelcomeComponent {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

/** What the window needs from its surroundings. Everything is optional so it can be tested alone. */
export interface WelcomeSurroundings {
  /** The terminal's height, when known. A short terminal gets a one-line title instead of the banner. */
  rows?: () => number | undefined;
}

/** Where pi puts the window: centred, at most 76 columns, one column clear of the terminal's edges. */
export const WELCOME_OVERLAY_OPTIONS = {
  width: 76,
  minWidth: 40,
  anchor: "center",
  margin: 1,
  maxHeight: "95%",
} as const;

const MAX_BOX_WIDTH = 76;
const PADDING = 2;
/** Below this text width the options stack (command, then description) instead of sitting side by side. */
const SIDE_BY_SIDE_FROM = 64;

interface Option {
  command: string;
  description: string;
}

const OPTIONS: readonly Option[] = [
  { command: "/login github-copilot", description: "GitHub Copilot. Draws on your Copilot plan's allowances." },
  {
    command: "/login anthropic",
    description:
      "Claude Pro or Max. Billed per token as extra usage, not from your plan's limits, which pi also warns about.",
  },
  { command: "/login", description: "An API key. Pick the provider and paste the key. Billed to that key." },
];

interface Row {
  /** Painted text. */
  text: string;
  /** Visible columns of `text`. */
  length: number;
}

function buildLines(product: Product, paint: Painter, boxWidth: number, withBanner: boolean): string[] {
  const textWidth = boxWidth - 2 - PADDING * 2;
  const rows: Row[] = [];
  const blank = () => rows.push({ text: "", length: 0 });
  /** Adds `raw` word-wrapped to the text width, each line indented and styled. */
  const add = (raw: string, style: (text: string) => string, indent = 0) => {
    for (const line of wrap(raw, textWidth - indent)) {
      rows.push({ text: `${" ".repeat(indent)}${style(line)}`, length: indent + line.length });
    }
  };
  const body = (raw: string) => paint.fg("text", raw);
  const command = (raw: string) => paint.bold(paint.fg("accent", raw));

  blank();
  if (withBanner) {
    const left = Math.floor((textWidth - BANNER_WIDTH) / 2);
    for (const text of renderBanner(paint, left)) rows.push({ text, length: left + BANNER_WIDTH });
  } else {
    add(product.name, (text) => paint.bold(paint.fg("accent", text)));
  }
  blank();
  add(`${product.name} is a coding agent for the whole team, built on pi.`, (text) => paint.fg("primary", text));
  blank();
  const intro =
    "To start, sign in with /login, then just type what you want done. pi's own start-up notes are behind this window and show when you close it. Pick whichever sign-in fits you:";
  add(intro, body);
  blank();

  if (textWidth >= SIDE_BY_SIDE_FROM) {
    const commandWidth = Math.max(...OPTIONS.map((option) => option.command.length)) + 2;
    for (const option of OPTIONS) {
      wrap(option.description, textWidth - commandWidth).forEach((line, i) => {
        const lead = i === 0 ? `${command(option.command)}${" ".repeat(commandWidth - option.command.length)}` : " ".repeat(commandWidth);
        rows.push({ text: `${lead}${body(line)}`, length: commandWidth + line.length });
      });
    }
  } else {
    for (const option of OPTIONS) {
      add(option.command, command);
      add(option.description, body, 2);
    }
  }
  blank();
  add("Press any key to continue", (text) => paint.bold(paint.fg("highlight", text)));
  blank();

  const edge = (left: string, fill: string, right: string) =>
    paint.bg("panel", paint.fg("secondary", `${left}${fill.repeat(boxWidth - 2)}${right}`));
  const side = paint.fg("secondary", "│");
  const framed = rows.map((row) =>
    paint.bg(
      "panel",
      `${side}${" ".repeat(PADDING)}${row.text}${" ".repeat(textWidth - row.length)}${" ".repeat(PADDING)}${side}`,
    ),
  );
  return [edge("╭", "─", "╮"), ...framed, edge("╰", "─", "╯")];
}

/**
 * The welcome: a framed window in the brand colours with the product banner, a line on what
 * the product is, the three ways to sign in, and what each costs. Any key dismisses it.
 */
export function createWelcomeComponent(
  product: Product,
  paint: Painter,
  done: () => void,
  surroundings: WelcomeSurroundings = {},
): WelcomeComponent {
  let dismissed = false;
  return {
    render(width) {
      const boxWidth = Math.min(width, MAX_BOX_WIDTH);
      if (boxWidth < 12) return [`${product.name}`.slice(0, boxWidth), "Press any key".slice(0, boxWidth)];

      const rows = surroundings.rows?.();
      if (bannerFits(product.name, boxWidth - 2 - PADDING * 2)) {
        const full = buildLines(product, paint, boxWidth, true);
        // Leave a row above and below. A terminal too short for the banner gets the one-line title.
        if (rows === undefined || full.length + 2 <= rows) return full;
      }
      return buildLines(product, paint, boxWidth, false);
    },
    handleInput() {
      if (dismissed) return;
      dismissed = true;
      done();
    },
    invalidate() {},
  };
}

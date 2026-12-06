import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createPainter, detectColorMode, type Painter } from "../brand.js";
import type { Product } from "../product.js";
import { BANNER, BANNER_FOR, BANNER_WIDTH } from "./banner.js";
import { wrap } from "./text.js";

interface WelcomeComponent {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
}

export interface WelcomeOptions {
  product: Product;
  version: string;
  stateDir: string;
  now?: () => Date;
}

/** What the window needs from its surroundings. Everything is optional so it can be tested alone. */
export interface WelcomeSurroundings {
  /** The terminal's height, when known. A short terminal gets a one-line title instead of the banner. */
  rows?: () => number | undefined;
  /** Called the first time the window is actually drawn. */
  onShown?: () => void;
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

export function welcomeMarkerPath(stateDir: string): string {
  return join(stateDir, "builtin", "welcome.json");
}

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
    const lines = BANNER.map((line) => line.padEnd(BANNER_WIDTH));
    paint.gradient(lines, "accent", "highlight").forEach((text, i) => {
      rows.push({ text: `${" ".repeat(left)}${text}`, length: left + lines[i]!.length });
    });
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
 * The first-launch welcome: a framed window in the brand colours with the product banner, a line on what
 * the product is, the three ways to sign in, and what each costs. Any key dismisses it.
 */
export function createWelcomeComponent(
  product: Product,
  paint: Painter,
  done: () => void,
  surroundings: WelcomeSurroundings = {},
): WelcomeComponent {
  let dismissed = false;
  let shown = false;
  return {
    render(width) {
      if (!shown) {
        shown = true;
        try {
          surroundings.onShown?.();
        } catch {}
      }
      const boxWidth = Math.min(width, MAX_BOX_WIDTH);
      if (boxWidth < 12) return [`${product.name}`.slice(0, boxWidth), "Press any key".slice(0, boxWidth)];

      const rows = surroundings.rows?.();
      const bannerFits = product.name === BANNER_FOR && boxWidth - 2 - PADDING * 2 >= BANNER_WIDTH;
      if (bannerFits) {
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

/** Writes the marker atomically. Returns false when it could not be written. */
function writeMarker(file: string, version: string, now: Date): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ shownAt: now.toISOString(), version })}\n`);
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/** Shows the welcome once per state folder, on the first interactive startup. */
export function registerWelcome(pi: ExtensionAPI, opts: WelcomeOptions): void {
  pi.on("session_start", (event, ctx) => {
    try {
      if (event.reason !== "startup" || ctx.mode !== "tui") return;
      const marker = welcomeMarkerPath(opts.stateDir);
      if (existsSync(marker)) return;
      // Not awaited: pi awaits handlers, so awaiting the overlay would stall startup.
      ctx.ui
        .custom<void>(
          (tui, theme, _keybindings, done) => {
            const paint = createPainter(detectColorMode(process.env, safeColorMode(theme)));
            return createWelcomeComponent(opts.product, paint, () => done(), {
              rows: () => {
                try {
                  return tui.terminal.rows;
                } catch {
                  return undefined;
                }
              },
              // The marker is written when the window is first drawn, so a window that never appears
              // does not use up the one welcome.
              onShown: () => {
                writeMarker(marker, opts.version, (opts.now ?? (() => new Date()))());
              },
            });
          },
          { overlay: true, overlayOptions: { ...WELCOME_OVERLAY_OPTIONS } },
        )
        .catch(() => {});
    } catch {}
  });
}

/** pi's own reading of the terminal's colour support, when its theme offers one. */
function safeColorMode(theme: { getColorMode?: () => "truecolor" | "256color" }): "truecolor" | "256color" | undefined {
  try {
    return theme.getColorMode?.();
  } catch {
    return undefined;
  }
}

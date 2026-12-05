import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Product } from "../product.js";
import { wrap } from "./text.js";

interface WelcomeTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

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

const MAX_TEXT_WIDTH = 78;

export function welcomeMarkerPath(stateDir: string): string {
  return join(stateDir, "builtin", "welcome.json");
}

interface Section {
  heading?: string;
  body: string;
}

function sections(product: Product): Section[] {
  return [
    { body: `${product.name} is a coding agent for the whole team, built on pi.` },
    { body: "Sign in with /login. There are three ways, and each is billed differently:" },
    {
      heading: "GitHub Copilot: /login github-copilot",
      body: "Draws on your Copilot plan's allowances.",
    },
    {
      heading: "Claude Pro or Max: /login anthropic",
      body: "Choose the Claude subscription sign-in. In third-party tools like this one it is billed per token as extra usage, not from your plan's limits, which pi also warns about.",
    },
    {
      heading: "An API key: /login",
      body: "Pick the provider and paste the key. Billed to that key.",
    },
    { body: "Press any key to continue." },
  ];
}

/** The first-launch welcome. Any key dismisses it. */
export function createWelcomeComponent(product: Product, theme: WelcomeTheme, done: () => void): WelcomeComponent {
  let dismissed = false;
  return {
    render(width) {
      const textWidth = Math.max(1, Math.min(width - 2, MAX_TEXT_WIDTH));
      const lines = [""];
      for (const section of sections(product)) {
        if (section.heading) {
          for (const line of wrap(section.heading, textWidth)) lines.push(`  ${theme.bold(theme.fg("accent", line))}`);
          for (const line of wrap(section.body, textWidth - 4)) lines.push(`      ${theme.fg("muted", line)}`);
        } else {
          for (const line of wrap(section.body, textWidth)) lines.push(`  ${line}`);
        }
        lines.push("");
      }
      return lines;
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
      writeMarker(marker, opts.version, (opts.now ?? (() => new Date()))());
      // Not awaited: pi awaits handlers, so awaiting the overlay would stall startup.
      ctx.ui
        .custom<void>((_tui, theme, _keybindings, done) => createWelcomeComponent(opts.product, theme, () => done()), {
          overlay: true,
        })
        .catch(() => {});
    } catch {}
  });
}

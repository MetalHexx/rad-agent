import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Product } from "../product.js";
import { truncate } from "./text.js";

interface HeaderTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

interface HeaderComponent {
  render(width: number): string[];
  invalidate(): void;
}

export interface HeaderOptions {
  product: Product;
  version: string;
  piVersion: string;
}

/** Builds the startup header. Plain text is truncated to the width before styling. */
export function createHeaderComponent(opts: HeaderOptions, theme: HeaderTheme): HeaderComponent {
  const title = `${opts.product.name}  v${opts.version}  (pi ${opts.piVersion})`;
  const hint = "Type /login to sign in.";
  return {
    render(width) {
      const w = Math.max(0, width);
      return [
        "",
        theme.bold(theme.fg("accent", truncate(title, w))),
        theme.fg("dim", truncate(hint, w)),
      ];
    },
    invalidate() {},
  };
}

/** Replaces pi's startup header with the product's, on every TUI session start (pi resets extension UI on reload). */
export function registerHeader(pi: ExtensionAPI, opts: HeaderOptions): void {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setHeader((_tui, theme) => createHeaderComponent(opts, theme));
  });
}

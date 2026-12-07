import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Product } from "../product.js";
import { bannerFits, renderBanner } from "../tui-components/banner.js";
import { createPainterForTheme, type ThemeColorInfo } from "../tui-components/brand.js";
import { truncate } from "./text.js";

interface HeaderTheme extends ThemeColorInfo {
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

/** The header's last line. Exported so tests can wait for the header itself, not just the product name (which the terminal title also carries). */
export const HEADER_HINT = "Type /login to sign in.";

/**
 * Builds the startup header. With room for it, the banner in the brand's colours sits above a grey line of versions
 * and the hint; in a narrower terminal (or under another product name) it is the one-line title, as before. The text
 * uses pi's theme colours, so it follows pi's theme; only the banner uses brand colours. With no colour support
 * (`NO_COLOR`, `TERM=dumb`) nothing is coloured, pi's own colours included, which pi would otherwise still draw.
 * Plain text is truncated to the width before styling.
 */
export function createHeaderComponent(opts: HeaderOptions, theme: HeaderTheme): HeaderComponent {
  const title = `${opts.product.name}  v${opts.version}  (pi ${opts.piVersion})`;
  // Under the art the name is already spelled out, so the line carries only the versions.
  const versions = `v${opts.version}  (pi ${opts.piVersion})`;
  const hint = HEADER_HINT;
  // The terminal's colour support does not change while the header is up, so the paint is worked out once.
  const paint = createPainterForTheme(theme);
  const banner = renderBanner(paint);
  const fg = (color: string, text: string): string => (paint.mode === "none" ? text : theme.fg(color, text));
  return {
    render(width) {
      const w = Math.max(0, width);
      if (bannerFits(opts.product.name, w)) {
        // The versions are pi's grey, not a brand colour: with no panel behind them, a brand "text" colour would
        // vanish on a light terminal theme, and grey is how pi itself shows secondary text.
        return ["", ...banner, fg("muted", truncate(versions, w)), fg("dim", truncate(hint, w))];
      }
      return ["", theme.bold(fg("accent", truncate(title, w))), fg("dim", truncate(hint, w))];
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

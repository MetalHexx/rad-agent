import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Dialogs } from "../team/connect.js";
import { createPainterForTheme, type BrandRole } from "../tui-components/brand.js";

type Level = "info" | "warning" | "error";

/** The brand's cyan, or its purple on a light theme, where cyan fades. A theme that can't say which it is counts as dark. */
function noticeRole(ctx: ExtensionContext): BrandRole {
  try {
    return ctx.ui.theme.appearance === "light" ? "secondary" : "highlight";
  } catch {
    return "highlight";
  }
}

/** Ends the terminal's faint. pi's own grey, which it draws an info notice in, is faint on its `system` theme and would dim ours. */
const NOT_FAINT = "\u001b[22m";

/** Our colour, which holds inside the grey of pi's status lines, where a notice of ours would go unseen. */
function painted(ctx: ExtensionContext, text: string): string {
  const paint = createPainterForTheme({ getColorMode: () => ctx.ui.theme.getColorMode() });
  return paint.mode === "none" ? text : `${NOT_FAINT}${paint.fg(noticeRole(ctx), text)}`;
}

/**
 * The one way `/team` and `/work` tell the person something. Info is painted, and only in the terminal: over RPC the
 * colour codes would be part of the text. Warnings and errors keep pi's own colours. Never throws: a stale context
 * throws once `/reload` or `/new` has replaced the session.
 */
export function say(ctx: ExtensionContext, text: string, level: Level = "info"): void {
  try {
    ctx.ui.notify(level === "info" && ctx.mode === "tui" ? painted(ctx, text) : text, level);
  } catch {}
}

/** pi's dialogs as the team's logic asks for them. */
export const dialogsOf = (ctx: ExtensionContext): Dialogs => ({
  select: (title, options) => ctx.ui.select(title, options),
  input: (title, placeholder) => ctx.ui.input(title, placeholder),
  confirm: (title, message) => ctx.ui.confirm(title, message),
  notify: (message, type) => say(ctx, message, type ?? "info"),
});

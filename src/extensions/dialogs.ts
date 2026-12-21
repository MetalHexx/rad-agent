import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Dialogs } from "../team/connect.js";

type Level = "info" | "warning" | "error";

/** Never throws: a stale context throws once `/reload` or `/new` has replaced the session. */
export function say(ctx: ExtensionContext, text: string, level: Level = "info"): void {
  try {
    ctx.ui.notify(text, level);
  } catch {}
}

/** pi's dialogs as the team's logic asks for them. */
export const dialogsOf = (ctx: ExtensionContext): Dialogs => ({
  select: (title, options) => ctx.ui.select(title, options),
  input: (title, placeholder) => ctx.ui.input(title, placeholder),
  confirm: (title, message) => ctx.ui.confirm(title, message),
  notify: (message, type) => say(ctx, message, type ?? "info"),
});

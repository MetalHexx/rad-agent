import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mergeProposed, type OpenedChange } from "../team/change.js";
import { withGitHub, type SharedEnv } from "../team/shared.js";
import * as words from "../team/words.js";

/** How it went, in words for whoever asked for the change. `ok`: it is merged, or on GitHub for a product owner to approve. */
export type Settled = { ok: true; text: string } | { ok: false; level: "warning" | "error"; text: string };

export interface SettleOptions {
  /** How the change reads once it is merged. */
  done: string;
  shared: SharedEnv;
  sleep: (ms: number) => Promise<void>;
}

/**
 * What comes after a change to the shared repo was opened as a pull request, the same for every kind of change: a
 * product owner is asked whether to approve it now or leave it for review, and anyone else is told who can approve it.
 */
export async function settleChange(ctx: ExtensionContext, opened: OpenedChange, o: SettleOptions): Promise<Settled> {
  if (!opened.byOwner) return { ok: true, text: words.sentForReview(opened.url, opened.owners) };
  const choice = await ctx.ui.select(words.openedTitle(opened.url), [words.OPTION_APPROVE_NOW, words.OPTION_LEAVE]);
  if (choice !== words.OPTION_APPROVE_NOW) return { ok: true, text: words.sentForReview(opened.url) };
  const merged = await withGitHub(o.shared, "merge the change", (src) => mergeProposed(src, opened, o.sleep));
  if (!merged.ok) return { ok: false, level: "error", text: words.mergeNotDone(merged.text, opened.url) };
  return merged.value.ok ? { ok: true, text: o.done } : { ok: false, level: "warning", text: words.mergeNotDone(merged.value.text, opened.url) };
}

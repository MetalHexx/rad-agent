import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Product } from "../../product.js";
import { createHeaderComponent } from "../../tui-components/header.js";
import { formatTitle } from "../../tui-components/title.js";

export interface BrandingOptions {
  product: Product;
  /** Rad Agent version. */
  version: string;
  /** The pinned pi version, supplied by the host. */
  piVersion: string;
}

/** pi rewrites the title after `session_start` handlers, and again after a slow startup package check on Windows. */
export const TITLE_REASSERT_DELAYS_MS = [0, 1_000, 5_000, 15_000, 30_000, 60_000];

/** The `branding` built-in: the product's startup header and terminal title. Type-only against pi. */
export function createBrandingExtension(opts: BrandingOptions): ExtensionFactory {
  return (pi) => {
    registerHeader(pi, opts);
    registerTitle(pi, opts);
  };
}

/** Replaces pi's startup header with the product's, on every TUI session start (pi resets extension UI on reload). */
function registerHeader(pi: ExtensionAPI, opts: BrandingOptions): void {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setHeader((_tui, theme) => createHeaderComponent(opts, theme));
  });
}

/**
 * Keeps the terminal title as the product's. Pending re-asserts live in this closure and are cleared on
 * `session_shutdown`, because a timer firing against an invalidated instance would throw inside pi's
 * fatal `uncaughtException` handler.
 */
function registerTitle(pi: ExtensionAPI, opts: { product: Product }): void {
  let timers: NodeJS.Timeout[] = [];
  let shutDown = false;

  const clearTimers = (): void => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  };

  const apply = (ctx: ExtensionContext): void => {
    try {
      if (shutDown || !ctx.hasUI) return;
      ctx.ui.setTitle(formatTitle(opts.product.name, pi.getSessionName(), ctx.cwd));
    } catch {}
  };

  pi.on("session_start", (_event, ctx) => {
    shutDown = false;
    clearTimers();
    apply(ctx);
    for (const delay of TITLE_REASSERT_DELAYS_MS) {
      const timer = setTimeout(() => apply(ctx), delay);
      timer.unref();
      timers.push(timer);
    }
  });

  pi.on("session_shutdown", () => {
    shutDown = true;
    clearTimers();
  });

  pi.on("session_info_changed", (_event, ctx) => apply(ctx));
  pi.on("agent_start", (_event, ctx) => apply(ctx));
  pi.on("agent_settled", (_event, ctx) => apply(ctx));
}

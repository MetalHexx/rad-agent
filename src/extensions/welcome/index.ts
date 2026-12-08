import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Product } from "../../product.js";
import { createPainterForTheme } from "../../tui-components/brand.js";
import { createWelcomeComponent, WELCOME_OVERLAY_OPTIONS } from "../../tui-components/welcome.js";

export interface WelcomeExtensionOptions {
  product: Product;
}

/** pi's stand-in when it has chosen no model: provider, id and api all "unknown" (pi's own `isUnknownModel`). */
function isPlaceholderModel(model: ExtensionContext["model"]): boolean {
  return model === undefined || (model.provider === "unknown" && model.id === "unknown" && model.api === "unknown");
}

/**
 * True only when pi chose no model (it reports a placeholder, not `undefined`) and its availability snapshot is
 * empty. pi picks the session model only from providers with configured auth, so this is pi's own verdict on
 * whether anything is signed in. A throw means "don't show".
 */
export function noUsableProvider(ctx: Pick<ExtensionContext, "model" | "modelRegistry">): boolean {
  try {
    return isPlaceholderModel(ctx.model) && ctx.modelRegistry.getAvailable().length === 0;
  } catch {
    return false;
  }
}

/** The `welcome` built-in: the sign-in window shown at an interactive startup while no model provider is usable. */
export function createWelcomeExtension(opts: WelcomeExtensionOptions): ExtensionFactory {
  return (pi) => {
    pi.on("session_start", (event, ctx) => {
      try {
        if (event.reason !== "startup" || ctx.mode !== "tui" || !noUsableProvider(ctx)) return;
        // Not awaited: pi awaits handlers, so awaiting the overlay would stall startup.
        ctx.ui
          .custom<void>(
            (tui, theme, _keybindings, done) =>
              createWelcomeComponent(opts.product, createPainterForTheme(theme), () => done(), {
                rows: () => {
                  try {
                    return tui.terminal.rows;
                  } catch {
                    return undefined;
                  }
                },
              }),
            { overlay: true, overlayOptions: { ...WELCOME_OVERLAY_OPTIONS } },
          )
          .catch(() => {});
      } catch {}
    });
  };
}

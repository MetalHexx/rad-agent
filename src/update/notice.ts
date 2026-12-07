import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { ENV_NO_UPDATE_CHECK, type Product } from "../product.js";
import { checkForUpdate, isCheckDue, newerThanCurrent, readUpdateCheckState } from "./check.js";

export function updateNoticeLine(product: Product, current: string, latest: { version: string; pi: string }): string {
  return `${product.name} ${latest.version} is available (you have ${current}). Run: ${product.command} update`;
}

/** pi's reading of a switch variable: `1`, `true` or `yes`, so `PI_OFFLINE=0` still means online. */
export const isOn = (value: string | undefined): boolean => value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";

/**
 * Hidden extension that shows a one-line "newer release available" notice at the start of an interactive
 * session. It shows what the last check cached right away, and refreshes a day-old cache in the background.
 * Nothing in the handler is awaited, and a check that outlives its session is dropped silently.
 */
export function createUpdateNoticeExtension(o: {
  product: Product;
  currentVersion: string;
  hostDir: string;
  baseUrl: string;
  /** Never touch the network: no background check, and no notice. */
  offline: boolean;
  env: NodeJS.ProcessEnv;
  now?: () => Date;
}): ExtensionFactory {
  const now = o.now ?? (() => new Date());
  return (pi) => {
    let shutDown = false;
    let shown = false;

    pi.on("session_shutdown", () => {
      shutDown = true;
    });

    pi.on("session_start", (event, ctx) => {
      if (event.reason !== "startup" || isOn(o.env[ENV_NO_UPDATE_CHECK]) || o.offline) return;
      try {
        if (ctx.mode !== "tui") return;
        const notify = (latest: { version: string; pi: string }): void => {
          shown = true;
          ctx.ui.notify(updateNoticeLine(o.product, o.currentVersion, latest), "info");
        };

        const state = readUpdateCheckState(o.hostDir);
        const cached = newerThanCurrent(state, o.currentVersion);
        if (cached) notify(cached);

        if (!isCheckDue(state, now())) return;
        // A throw inside a timer or promise callback would reach pi's fatal uncaughtException handler, and
        // the ctx throws once a /new or /reload has replaced this session, hence the guards around notify.
        setImmediate(() => {
          void (async () => {
            try {
              const latest = await checkForUpdate({
                hostDir: o.hostDir,
                currentVersion: o.currentVersion,
                baseUrl: o.baseUrl,
                now: now(),
              });
              if (shutDown || shown || !latest) return;
              notify(latest);
            } catch {}
          })();
        });
      } catch {}
    });
  };
}

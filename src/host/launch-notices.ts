import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Product } from "../product.js";

export interface LaunchNoticeOptions {
  product: Product;
  platform: NodeJS.Platform;
  /** Returns the Git Bash path, or undefined when it was not found. */
  gitBash: () => string | undefined;
  stderr: (line: string) => void;
}

export function gitBashPointer(product: Product): string {
  return `Git Bash (Git for Windows) was not found, so agent shell commands may fail. Install it with: winget install --id Git.Git -e --source winget, then restart ${product.name}.`;
}

/** Host-owned startup notices, kept separate from the built-in extension. */
export function createLaunchNoticesExtension(opts: LaunchNoticeOptions): ExtensionFactory {
  return (pi) => {
    let shutDown = false;
    let shown = false;

    pi.on("session_shutdown", () => {
      shutDown = true;
    });

    pi.on("session_start", (event, ctx) => {
      if (event.reason !== "startup" || opts.platform !== "win32") return;
      // `git var` may spawn, so defer. A throw inside a deferred callback would hit pi's fatal
      // uncaughtException handler, hence the blanket catch and the shutdown guard.
      setImmediate(() => {
        try {
          if (shutDown || shown || opts.gitBash() !== undefined) return;
          shown = true;
          const line = gitBashPointer(opts.product);
          if (ctx.mode === "tui") ctx.ui.notify(line, "warning");
          else opts.stderr(line);
        } catch {}
      });
    });
  };
}

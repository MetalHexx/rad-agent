import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

export interface PiRuntime {
  main(args: string[], options?: { extensionFactories?: InlineExtension[] }): Promise<void>;
  /** pi's own `VERSION` export, e.g. "1.8.0". */
  version: string;
}

interface PiModule {
  main?: PiRuntime["main"];
  VERSION?: string;
}

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

function toRuntime(mod: PiModule): PiRuntime | undefined {
  if (typeof mod.main !== "function") return undefined;
  return { main: mod.main, version: String(mod.VERSION ?? "") };
}

/**
 * The only place pi is imported at runtime. Prefers pi's bundled entry (several times faster to
 * load than the public one) and falls back to the public entry when the bundle is absent.
 */
export async function loadPi(): Promise<PiRuntime> {
  const entry = import.meta.resolve(PI_PACKAGE);
  const bundleUrl = new URL("./bundle/index.js", entry);
  if (existsSync(fileURLToPath(bundleUrl))) {
    const runtime = toRuntime((await import(bundleUrl.href)) as PiModule);
    if (runtime) return runtime;
  }
  const runtime = toRuntime((await import(PI_PACKAGE)) as PiModule);
  if (!runtime) throw new Error(`${PI_PACKAGE} does not export a main function`);
  return runtime;
}

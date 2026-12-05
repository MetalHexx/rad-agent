import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Product } from "../product.js";
import { registerHeader } from "./header.js";
import { registerTitle } from "./title.js";
import { registerWelcome } from "./welcome.js";

export interface RadAgentExtensionOptions {
  product: Product;
  /** Rad Agent version. */
  version: string;
  /** The pinned pi version, supplied by the host. */
  piVersion: string;
  /** Resolved state folder (`~/.rad` or `RAD_AGENT_HOME`). */
  stateDir: string;
  now?: () => Date;
}

/** The built-in extension: product header, terminal title and the first-launch welcome. Type-only against pi. */
export function createRadAgentExtension(opts: RadAgentExtensionOptions): ExtensionFactory {
  return (pi) => {
    registerHeader(pi, opts);
    registerTitle(pi, opts);
    registerWelcome(pi, opts);
  };
}

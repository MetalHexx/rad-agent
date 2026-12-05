import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Product {
  name: string;
  command: string;
  stateDirName: string;
  repository: string;
}

export const PRODUCT: Product = JSON.parse(
  readFileSync(new URL("../product.json", import.meta.url), "utf8"),
) as Product;

export const ENV_PREFIX: string = PRODUCT.command.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** Environment variable name for this product, e.g. `envName("HOME")` is `RAD_AGENT_HOME`. */
export function envName(suffix: string): string {
  return `${ENV_PREFIX}_${suffix}`;
}

/** The product's state folder: the `<PREFIX>_HOME` override when set, else `<home>/<stateDirName>`. */
export function resolveStateDir(env: NodeJS.ProcessEnv = process.env, home?: string): string {
  const override = env[envName("HOME")];
  if (override) return resolve(override);
  return join(home ?? homedir(), PRODUCT.stateDirName);
}

/** Base URL of the GitHub releases (or the `<PREFIX>_RELEASE_BASE_URL` override), without a trailing slash. */
export function releasesBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[envName("RELEASE_BASE_URL")];
  if (override) return override.replace(/\/+$/, "");
  return `https://github.com/${PRODUCT.repository}/releases`;
}

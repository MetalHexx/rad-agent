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

/** Setting this to `1`, `true` or `yes` turns off the launch-time check for a newer release. */
export const ENV_NO_UPDATE_CHECK: string = envName("NO_UPDATE_CHECK");

/** Overrides where releases are downloaded from. */
export const ENV_RELEASE_BASE_URL: string = envName("RELEASE_BASE_URL");

/** Base URL of the GitHub releases (or the `<PREFIX>_RELEASE_BASE_URL` override), without a trailing slash. */
export function releasesBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ENV_RELEASE_BASE_URL];
  if (override) return override.replace(/\/+$/, "");
  return `https://github.com/${PRODUCT.repository}/releases`;
}

/** The GitHub API a registry is fetched from; the only host a GitHub credential is sent to. */
export const GITHUB_API = "https://api.github.com";

/** Overrides the GitHub API the repo registry talks to. Only a test seam: credentials are never sent to it. */
export const ENV_GITHUB_API_URL: string = envName("GITHUB_API_URL");

/** Base URL of the GitHub API (or the `<PREFIX>_GITHUB_API_URL` override), without a trailing slash. */
export function githubApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ENV_GITHUB_API_URL];
  if (override) return override.replace(/\/+$/, "");
  return GITHUB_API;
}

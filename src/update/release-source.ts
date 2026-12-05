import { TARGETS, type TargetId } from "../layout.js";

export interface ReleaseManifest {
  version: string;
  name: string;
  pi: string;
  node: string;
  commit: string;
  assets: Partial<Record<TargetId, { file: string; sha256: string }>>;
}

export type FetchImpl = (url: string, init?: { signal?: AbortSignal; redirect?: "follow" }) => Promise<Response>;

/** The server could not be reached, answered with an error, or sent something unusable. */
export class NetworkError extends Error {
  constructor(
    message: string,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "NetworkError";
  }
}

/** The server answered with an HTTP error status other than 404. */
export class HttpStatusError extends NetworkError {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`${url} answered HTTP ${status}`, url);
    this.name = "HttpStatusError";
  }
}

/** The release manifest was fetched but is not a valid manifest. */
export class InvalidManifestError extends NetworkError {
  constructor(message: string, url: string) {
    super(message, url);
    this.name = "InvalidManifestError";
  }
}

/** The server answered 404: there is no such release or file. */
export class ReleaseNotFoundError extends Error {
  constructor(readonly url: string) {
    super(`not found: ${url}`);
    this.name = "ReleaseNotFoundError";
  }
}

const trimSlashes = (url: string): string => url.replace(/\/+$/, "");

/** The latest release's manifest, or that of `v<version>`. */
export function manifestUrl(baseUrl: string, version?: string): string {
  const base = trimSlashes(baseUrl);
  return version === undefined ? `${base}/latest/download/release.json` : `${base}/download/v${version}/release.json`;
}

export function assetUrl(baseUrl: string, version: string, file: string): string {
  return `${trimSlashes(baseUrl)}/download/v${version}/${file}`;
}

/** Folder-name-safe: the installers accept the same characters, and a version becomes a directory name. */
export const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isBareFileName = (file: string): boolean => file !== "" && file !== "." && file !== ".." && !/[\\/]/.test(file);

function parseManifest(value: unknown, url: string): ReleaseManifest {
  const bad = (what: string): InvalidManifestError => new InvalidManifestError(`the release manifest is invalid: ${what}`, url);
  if (!isRecord(value)) throw bad("not an object");
  for (const key of ["version", "name", "pi", "node", "commit"] as const) {
    if (typeof value[key] !== "string" || value[key] === "") throw bad(`"${key}" is missing`);
  }
  if (!SAFE_VERSION.test(value.version as string)) throw bad(`"${value.version as string}" is not a usable version`);
  if (!isRecord(value.assets)) throw bad('"assets" is missing');
  const assets: ReleaseManifest["assets"] = {};
  for (const target of TARGETS) {
    const asset = value.assets[target];
    if (asset === undefined) continue;
    if (!isRecord(asset) || typeof asset.file !== "string" || typeof asset.sha256 !== "string") throw bad(`asset ${target} is malformed`);
    if (!isBareFileName(asset.file) || !/^[0-9a-fA-F]{64}$/.test(asset.sha256)) throw bad(`asset ${target} is malformed`);
    assets[target] = { file: asset.file, sha256: asset.sha256 };
  }
  return {
    version: value.version as string,
    name: value.name as string,
    pi: value.pi as string,
    node: value.node as string,
    commit: value.commit as string,
    assets,
  };
}

/**
 * Fetches and validates a release manifest. Without `fetchImpl` this is `globalThis.fetch`, which inside pi
 * already goes through pi's proxy-aware dispatcher. A 404 is a `ReleaseNotFoundError`; any other failure is a `NetworkError`.
 */
export async function fetchManifest(
  baseUrl: string,
  version: string | undefined,
  opts: { timeoutMs: number; signal?: AbortSignal; fetchImpl?: FetchImpl },
): Promise<ReleaseManifest> {
  const url = manifestUrl(baseUrl, version);
  const fetchImpl: FetchImpl = opts.fetchImpl ?? ((target, init) => fetch(target, init));
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let body: string;
  try {
    const response = await fetchImpl(url, { signal, redirect: "follow" });
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      throw new ReleaseNotFoundError(url);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new HttpStatusError(response.status, url);
    }
    body = await response.text();
  } catch (error) {
    if (error instanceof ReleaseNotFoundError || error instanceof NetworkError) throw error;
    throw new NetworkError(`could not fetch ${url}`, url, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new InvalidManifestError("the release manifest is not valid JSON", url);
  }
  return parseManifest(parsed, url);
}

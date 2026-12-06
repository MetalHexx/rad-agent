import { createHash } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { NetworkError, ReleaseNotFoundError, type FetchImpl } from "./release-source.js";

/** The downloaded file does not hash to the published checksum. */
export class ChecksumMismatchError extends Error {
  constructor(readonly file: string) {
    super(`the download of ${file} did not match its published checksum`);
    this.name = "ChecksumMismatchError";
  }
}

/**
 * A `fetch` that honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (either case). undici is imported here
 * and nowhere else, and only on the update command's path: loading it costs about 190 ms.
 */
export async function proxyAwareFetch(): Promise<FetchImpl> {
  const { fetch, EnvHttpProxyAgent } = await import("undici");
  const dispatcher = new EnvHttpProxyAgent();
  // undici's Response is structurally the global one; its declaration is a separate type.
  return (url, init) => fetch(url, { ...init, dispatcher }) as unknown as Promise<Response>;
}

/**
 * pi applies its `httpProxy` setting with `??=` before it fetches anything; the update command runs before pi,
 * so it does the same. A missing or unreadable settings file means no setting.
 */
export function applyHttpProxySetting(settingsFile: string, env: NodeJS.ProcessEnv): void {
  let value: unknown;
  try {
    value = (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown> | null)?.["httpProxy"];
  } catch {
    return;
  }
  const proxy = typeof value === "string" ? value.trim() : "";
  if (!proxy) return;
  env["HTTP_PROXY"] ??= proxy;
  env["HTTPS_PROXY"] ??= proxy;
}

/**
 * Streams `url` into `destFile` while hashing it. A checksum mismatch deletes the file and throws
 * `ChecksumMismatchError`; a failed or cut-off transfer throws `NetworkError` (404 is `ReleaseNotFoundError`).
 */
export async function downloadVerified(o: {
  url: string;
  destFile: string;
  sha256: string;
  fetchImpl: FetchImpl;
  signal?: AbortSignal;
  /** Called once the response headers arrive, with the size when the server announced it. */
  onStart?: (bytes: number | undefined) => void;
}): Promise<void> {
  const hash = createHash("sha256");
  try {
    const response = await o.fetchImpl(o.url, { signal: o.signal, redirect: "follow" });
    if (response.status === 404) throw new ReleaseNotFoundError(o.url);
    if (!response.ok || !response.body) throw new NetworkError(`${o.url} answered HTTP ${response.status}`, o.url);
    const length = Number(response.headers.get("content-length"));
    o.onStart?.(Number.isFinite(length) && length > 0 ? length : undefined);

    await pipeline(
      Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(o.destFile),
      { signal: o.signal },
    );
  } catch (error) {
    await rm(o.destFile, { force: true });
    if (error instanceof ReleaseNotFoundError || error instanceof NetworkError) throw error;
    if (o.signal?.aborted) throw error;
    if (isFileSystemError(error)) throw error;
    throw new NetworkError(`the download from ${o.url} was interrupted`, o.url, { cause: error });
  }
  if (hash.digest("hex") !== o.sha256.toLowerCase()) {
    await rm(o.destFile, { force: true });
    throw new ChecksumMismatchError(basename(o.destFile));
  }
}

function isFileSystemError(error: unknown): boolean {
  const syscall = (error as NodeJS.ErrnoException | undefined)?.syscall;
  return typeof syscall === "string" && ["open", "write", "close", "mkdir"].includes(syscall);
}

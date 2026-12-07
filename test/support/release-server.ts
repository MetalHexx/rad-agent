import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export type ReleaseFault = "corrupt" | "drop-midway";

export interface ServedRelease {
  version: string;
  /** Folder holding that release's files: archives, `SHA256SUMS`, `release.json`, installers. */
  dir: string;
}

export interface ReleaseServer {
  /** `http://127.0.0.1:<port>/releases`, laid out like GitHub's releases URL. */
  baseUrl: string;
  /** Every request path received, in order. */
  requests: string[];
  /** Makes every later response for `file` (a bare file name) faulty; `null` clears it. */
  setFault(file: string, fault: ReleaseFault | null): void;
  /** Serves `body` instead of the file's real content for every later response; `null` clears it. */
  setBody(file: string, body: string | null): void;
  close(): Promise<void>;
}

const LATEST = /^\/releases\/latest\/download\/([^/]+)$/;
const VERSIONED = /^\/releases\/download\/v([^/]+)\/([^/]+)$/;

function notFound(res: ServerResponse): void {
  res.writeHead(404, { "content-type": "text/plain" }).end("not found");
}

/** Flips one bit in the first byte so any checksum over the content no longer matches. */
function corrupted(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  if (copy.length > 0) copy[0] = copy[0]! ^ 0x01;
  return copy;
}

/**
 * Serves release folders the way GitHub does: `/releases/latest/download/<file>` redirects to
 * `/releases/download/v<latest>/<file>`, and each versioned path serves from that release's folder.
 */
export async function startReleaseServer(options: { releases: ServedRelease[]; latest: string }): Promise<ReleaseServer> {
  const dirs = new Map(options.releases.map((release) => [release.version, release.dir]));
  const requests: string[] = [];
  const faults = new Map<string, ReleaseFault>();
  const bodies = new Map<string, string>();
  let baseUrl = "";

  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    requests.push(path);

    const latest = LATEST.exec(path);
    if (latest) {
      res.writeHead(302, { location: `${baseUrl}/download/v${options.latest}/${latest[1]}` }).end();
      return;
    }

    const versioned = VERSIONED.exec(path);
    const dir = versioned ? dirs.get(versioned[1]!) : undefined;
    const file = versioned?.[2];
    if (!dir || !file || file === "." || file === ".." || file.includes("\\")) {
      notFound(res);
      return;
    }

    const full = join(dir, file);
    const fault = faults.get(file);
    const override = bodies.get(file);
    stat(full)
      .then(async (info) => {
        if (!info.isFile()) return notFound(res);
        if (override !== undefined) {
          res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(Buffer.byteLength(override)) }).end(override);
          return;
        }
        const headers = { "content-type": "application/octet-stream", "content-length": String(info.size) };
        if (fault === "corrupt") {
          const body = corrupted(await readFile(full));
          res.writeHead(200, headers).end(body);
        } else if (fault === "drop-midway") {
          res.writeHead(200, headers);
          const half = Math.max(1, Math.floor(info.size / 2));
          const stream = createReadStream(full, { start: 0, end: half - 1 });
          stream.on("data", (chunk) => res.write(chunk));
          stream.on("end", () => res.socket?.destroy());
          stream.on("error", () => res.socket?.destroy());
        } else {
          res.writeHead(200, headers);
          createReadStream(full).pipe(res);
        }
      })
      .catch(() => notFound(res));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`;

  return {
    baseUrl,
    requests,
    setFault(file, fault) {
      if (fault === null) faults.delete(file);
      else faults.set(file, fault);
    },
    setBody(file, body) {
      if (body === null) bodies.delete(file);
      else bodies.set(file, body);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

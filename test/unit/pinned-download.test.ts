import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractArchive, fetchPinned, sha256File } from "../../scripts/lib/pinned-download.mjs";

const BODY = "pinned archive bytes";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

let scratch: string;
let server: Server;
let hits: number;
let base: string;

beforeEach(async () => {
  scratch = mkdtempSync(join(tmpdir(), "rad-pinned-test-"));
  hits = 0;
  server = createServer((request, response) => {
    hits++;
    if (request.url === "/missing.zip") {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.end(BODY);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

const options = (overrides: Record<string, unknown> = {}) => ({
  url: `${base}/tool.zip`,
  file: "tool.zip",
  expected: sha(BODY),
  cacheDir: join(scratch, "cache"),
  pinFile: "build/tools.json",
  log: () => {},
  ...overrides,
});

describe("pinned downloads", () => {
  it("hashes a file", async () => {
    const file = join(scratch, "a.txt");
    writeFileSync(file, BODY);
    expect(await sha256File(file)).toBe(sha(BODY));
  });

  it("downloads once, verifies the checksum, and reuses the cached copy afterwards", async () => {
    const lines: string[] = [];
    const first = await fetchPinned(options({ log: (line: string) => lines.push(line) }));
    expect(readFileSync(first, "utf8")).toBe(BODY);
    expect(first).toBe(join(scratch, "cache", "tool.zip"));
    expect(lines).toEqual([`downloading ${base}/tool.zip`]);

    await fetchPinned(options({ log: (line: string) => lines.push(line) }));
    expect(hits).toBe(1);
    expect(lines).toHaveLength(1);
  });

  it("throws on a checksum mismatch and leaves no file behind", async () => {
    await expect(fetchPinned(options({ expected: sha("something else") }))).rejects.toThrow(/tool\.zip checksum mismatch/);
    expect(existsSync(join(scratch, "cache", "tool.zip"))).toBe(false);
  });

  it("downloads again when the cached copy no longer matches the pin", async () => {
    mkdirSync(join(scratch, "cache"), { recursive: true });
    writeFileSync(join(scratch, "cache", "tool.zip"), "corrupt");
    const file = await fetchPinned(options());
    expect(readFileSync(file, "utf8")).toBe(BODY);
    expect(hits).toBe(1);
  });

  it("names the URL and the cause when the server cannot be reached", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const error = await fetchPinned(options({ url: `http://127.0.0.1:${port}/tool.zip` })).catch((e: Error) => e);
    expect((error as Error).message).toMatch(new RegExp(`^download of http://127\.0\.0\.1:${port}/tool\.zip failed: .+`));
    expect((error as Error).message).not.toMatch(/failed: fetch failed$/);
  });

  it("throws on an HTTP error, naming the status", async () => {
    await expect(fetchPinned(options({ url: `${base}/missing.zip`, file: "missing.zip" }))).rejects.toThrow(/HTTP 404/);
  });

  it("throws, naming the pin file, when the pin has no checksum", async () => {
    await expect(fetchPinned(options({ expected: undefined }))).rejects.toThrow(/build\/tools\.json has no sha256 for tool\.zip/);
    expect(hits).toBe(0);
  });
});

describe("extracting an archive", () => {
  // Windows archives are zips, unpacked with the system's own tar.exe; the real packager run covers that path.
  it.skipIf(process.platform === "win32")("returns the single top-level folder", () => {
    const source = join(scratch, "source");
    mkdirSync(join(source, "tool-1.0"), { recursive: true });
    writeFileSync(join(source, "tool-1.0", "tool"), "x");
    const archive = join(scratch, "tool.tar.gz");
    expect(spawnSync("tar", ["-czf", archive, "-C", source, "tool-1.0"]).status).toBe(0);
    const top = extractArchive(archive, join(scratch, "work"));
    expect(top).toBe(join(scratch, "work", "tool-1.0"));
    expect(readFileSync(join(top, "tool"), "utf8")).toBe("x");
  });

  it.skipIf(process.platform === "win32")("throws when the archive does not have exactly one top-level folder", () => {
    const source = join(scratch, "source");
    mkdirSync(join(source, "one"), { recursive: true });
    mkdirSync(join(source, "two"), { recursive: true });
    const archive = join(scratch, "two.tar.gz");
    expect(spawnSync("tar", ["-czf", archive, "-C", source, "one", "two"]).status).toBe(0);
    expect(() => extractArchive(archive, join(scratch, "work"))).toThrow(/unexpected layout/);
  });

  it("throws, not exits, when the archive cannot be read", () => {
    const archive = join(scratch, process.platform === "win32" ? "bad.zip" : "bad.tar.gz");
    writeFileSync(archive, "not an archive");
    expect(() => extractArchive(archive, join(scratch, "work"))).toThrow(/failed/);
  });
});

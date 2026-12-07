import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_INTERVAL_MS, checkForUpdate, readUpdateCheckState, updateCheckFile } from "../../../src/update/check.js";
import {
  HttpStatusError,
  InvalidManifestError,
  NetworkError,
  ReleaseNotFoundError,
  type ReleaseManifest,
  type fetchManifest,
} from "../../../src/update/release-source.js";

const NOW = new Date("2026-01-10T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

function manifest(version: string, pi = "1.8.0"): ReleaseManifest {
  return { version, name: "Rad Agent", pi, node: "26.0.0", commit: "abc", assets: {} };
}

describe("checkForUpdate", () => {
  let hostDir: string;
  beforeEach(() => {
    hostDir = mkdtempSync(join(tmpdir(), "rad-agent-check-"));
  });
  afterEach(() => {
    rmSync(hostDir, { recursive: true, force: true });
  });

  const seed = (state: unknown): void => {
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(updateCheckFile(hostDir), JSON.stringify(state));
  };
  const check = (fetch: typeof fetchManifest, currentVersion = "0.1.0") =>
    checkForUpdate({ hostDir, currentVersion, baseUrl: "http://release.test", now: NOW, fetch });

  it("fetches when there is no state, returns the newer release and caches it", async () => {
    const fetch = vi.fn(async () => manifest("0.2.0", "1.9.0"));

    await expect(check(fetch)).resolves.toEqual({ version: "0.2.0", pi: "1.9.0" });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("http://release.test", undefined, expect.objectContaining({ timeoutMs: 5000 }));
    expect(readUpdateCheckState(hostDir)).toEqual({ checkedAt: NOW.toISOString(), latest: { version: "0.2.0", pi: "1.9.0" } });
    expect(readdirSync(hostDir)).toEqual(["update-check.json"]);
  });

  it("skips the fetch while the state is fresh and answers from it", async () => {
    seed({ checkedAt: ago(CHECK_INTERVAL_MS - 60_000), latest: { version: "0.2.0", pi: "1.9.0" } });
    const fetch = vi.fn(async () => manifest("9.9.9"));

    await expect(check(fetch)).resolves.toEqual({ version: "0.2.0", pi: "1.9.0" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fetches again once the state is older than the interval", async () => {
    seed({ checkedAt: ago(CHECK_INTERVAL_MS + 1), latest: { version: "0.2.0", pi: "1.9.0" } });
    const fetch = vi.fn(async () => manifest("0.3.0"));

    await expect(check(fetch)).resolves.toEqual({ version: "0.3.0", pi: "1.8.0" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("returns nothing when the latest release is not newer than this one", async () => {
    await expect(check(async () => manifest("0.1.0"))).resolves.toBeUndefined();
    expect(readUpdateCheckState(hostDir)?.latest?.version).toBe("0.1.0");
    await expect(check(async () => manifest("0.0.9"), "0.1.0")).resolves.toBeUndefined();
  });

  it("does not throw offline and does not record the failed attempt, so the next launch tries again", async () => {
    seed({ checkedAt: ago(CHECK_INTERVAL_MS + 1), latest: { version: "0.2.0", pi: "1.9.0" } });
    const offline = vi.fn(async () => {
      throw new NetworkError("offline", "http://release.test");
    });

    await expect(check(offline)).resolves.toBeUndefined();
    expect(readUpdateCheckState(hostDir)?.checkedAt).toBe(ago(CHECK_INTERVAL_MS + 1));
  });

  it.each([
    ["answers HTTP 503", () => new HttpStatusError(503, "http://release.test/latest/download/release.json")],
    ["has no manifest", () => new ReleaseNotFoundError("http://release.test/latest/download/release.json")],
    ["serves an unusable manifest", () => new InvalidManifestError("the release manifest is invalid", "http://release.test")],
  ])("records the attempt, keeping the earlier answer, when the server %s", async (_name, failure) => {
    seed({ checkedAt: ago(CHECK_INTERVAL_MS + 1), latest: { version: "0.2.0", pi: "1.9.0" } });
    const broken = vi.fn(async () => {
      throw failure();
    });

    await expect(check(broken)).resolves.toBeUndefined();
    expect(readUpdateCheckState(hostDir)).toEqual({ checkedAt: NOW.toISOString(), latest: { version: "0.2.0", pi: "1.9.0" } });

    await check(broken);
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it("records an attempt that found no manifest even when nothing was cached before", async () => {
    const missing = vi.fn(async () => {
      throw new ReleaseNotFoundError("http://release.test/latest/download/release.json");
    });

    await expect(check(missing)).resolves.toBeUndefined();
    expect(readUpdateCheckState(hostDir)).toEqual({ checkedAt: NOW.toISOString() });
  });

  it("treats an unreadable state file as no state", async () => {
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(updateCheckFile(hostDir), "{not json");
    const fetch = vi.fn(async () => manifest("0.2.0"));

    await expect(check(fetch)).resolves.toMatchObject({ version: "0.2.0" });
    expect(JSON.parse(readFileSync(updateCheckFile(hostDir), "utf8")).checkedAt).toBe(NOW.toISOString());
  });
});

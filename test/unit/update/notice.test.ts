import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCT } from "../../../src/product.js";
import { CHECK_INTERVAL_MS, updateCheckFile } from "../../../src/update/check.js";
import { createUpdateNoticeExtension, isOn, updateNoticeLine } from "../../../src/update/notice.js";
import { createFakePi } from "../extensions/fake-pi.js";

const NOW = new Date("2026-01-10T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

describe("update notice", () => {
  let hostDir: string;
  let manifestRequests: string[];
  let latestVersion: string;

  beforeEach(() => {
    hostDir = mkdtempSync(join(tmpdir(), "rad-agent-notice-"));
    manifestRequests = [];
    latestVersion = "0.2.0";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        manifestRequests.push(url);
        const body = { version: latestVersion, name: "Rad Agent", pi: "1.9.0", node: "26.0.0", commit: "abc", assets: {} };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(hostDir, { recursive: true, force: true });
  });

  const seed = (state: unknown): void => {
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(updateCheckFile(hostDir), JSON.stringify(state));
  };

  function setup(opts: { env?: NodeJS.ProcessEnv; mode?: "tui" | "print"; offline?: boolean } = {}) {
    const fake = createFakePi({ mode: opts.mode ?? "tui" });
    createUpdateNoticeExtension({
      product: PRODUCT,
      currentVersion: "0.1.0",
      hostDir,
      baseUrl: "http://release.test",
      offline: opts.offline ?? false,
      env: opts.env ?? {},
      now: () => NOW,
    })(fake.pi);
    return fake;
  }

  it.each([["1", true], ["true", true], ["YES", true], ["0", false], ["false", false], [undefined, false]])(
    "reads the switch value %s as %s",
    (value, expected) => {
      expect(isOn(value)).toBe(expected);
    },
  );

  it("words the notice with both versions and the command to run", () => {
    expect(updateNoticeLine(PRODUCT, "0.1.0", { version: "0.2.0", pi: "1.9.0" })).toBe(
      "Rad Agent 0.2.0 is available (you have 0.1.0). Run: rad-agent update",
    );
  });

  it("shows a cached newer release immediately and does not fetch while the cache is fresh", async () => {
    seed({ checkedAt: ago(60_000), latest: { version: "0.2.0", pi: "1.9.0" } });
    const t = setup();

    await t.emit("session_start", { reason: "startup" });

    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(updateNoticeLine(PRODUCT, "0.1.0", { version: "0.2.0", pi: "1.9.0" }), "info");
    await flush();
    expect(manifestRequests).toEqual([]);
  });

  it("fetches in the background when there is no cache and then notifies once", async () => {
    const t = setup();

    await t.emit("session_start", { reason: "startup" });
    expect(t.notify).not.toHaveBeenCalled();
    await flush();
    await flush();

    expect(manifestRequests).toEqual(["http://release.test/latest/download/release.json"]);
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining("0.2.0"), "info");
  });

  it("shows at most one notice per launch when a stale cache already announced the release", async () => {
    seed({ checkedAt: ago(CHECK_INTERVAL_MS + 1), latest: { version: "0.2.0", pi: "1.9.0" } });
    const t = setup();

    await t.emit("session_start", { reason: "startup" });
    await flush();
    await flush();

    expect(manifestRequests).toHaveLength(1);
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it("stays silent when this build is current, offline, or the fetch fails", async () => {
    latestVersion = "0.1.0";
    const current = setup();
    await current.emit("session_start", { reason: "startup" });
    await flush();
    await flush();
    expect(current.notify).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const offline = setup();
    await offline.emit("session_start", { reason: "startup" });
    await flush();
    await flush();
    expect(offline.notify).not.toHaveBeenCalled();
  });

  it("does nothing outside an interactive startup, or when checks are switched off", async () => {
    const cases = [
      { t: setup({ mode: "print" }), reason: "startup" },
      { t: setup(), reason: "reload" },
      { t: setup({ env: { RAD_AGENT_NO_UPDATE_CHECK: "1" } }), reason: "startup" },
      { t: setup({ offline: true }), reason: "startup" },
    ];
    for (const { t, reason } of cases) {
      await t.emit("session_start", { reason });
      await flush();
      await flush();
      expect(t.notify).not.toHaveBeenCalled();
    }
    expect(manifestRequests).toEqual([]);
  });

  it.each([
    ["RAD_AGENT_NO_UPDATE_CHECK", "0"],
    ["RAD_AGENT_NO_UPDATE_CHECK", "false"],
  ])("still checks when %s is %s", async (name, value) => {
    const t = setup({ env: { [name]: value } });

    await t.emit("session_start", { reason: "startup" });
    await flush();
    await flush();

    expect(manifestRequests).toHaveLength(1);
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it.each(["true", "TRUE", "yes"])("switches the check off with %s, as pi reads its own flags", async (value) => {
    const t = setup({ env: { RAD_AGENT_NO_UPDATE_CHECK: value } });

    await t.emit("session_start", { reason: "startup" });
    await flush();
    await flush();

    expect(manifestRequests).toEqual([]);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("drops a late result after shutdown without throwing", async () => {
    const t = setup();

    await t.emit("session_start", { reason: "startup" });
    await t.emit("session_shutdown", { reason: "reload" });
    await flush();
    await flush();

    expect(manifestRequests).toHaveLength(1);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("swallows a stale context that throws when the result arrives", async () => {
    const t = setup();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      await t.emit("session_start", { reason: "startup" });
      t.invalidate();
      await flush();
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(t.notify).not.toHaveBeenCalled();
  });
});

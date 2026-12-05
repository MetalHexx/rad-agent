import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRadAgentExtension } from "../../../src/extension/index.js";
import { formatTitle, TITLE_REASSERT_DELAYS_MS } from "../../../src/extension/title.js";
import { PRODUCT } from "../../../src/product.js";
import { createFakePi, type FakeOptions } from "./fake-pi.js";

const factory = createRadAgentExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0", stateDir: "unused" });

function install(opts: FakeOptions = {}) {
  const fake = createFakePi({ mode: "rpc", ...opts });
  factory(fake.pi);
  return fake;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("title", () => {
  it("formats with and without a session name", () => {
    expect(formatTitle("Rad Agent", undefined, join("work", "my-project"))).toBe("Rad Agent - my-project");
    expect(formatTitle("Rad Agent", "fix bug", resolve("work", "my-project"))).toBe("Rad Agent - fix bug - my-project");
  });

  it("sets the title on session start for an unnamed and a named session", async () => {
    const unnamed = install();
    await unnamed.emit("session_start", { reason: "startup" });
    expect(unnamed.setTitle).toHaveBeenLastCalledWith("Rad Agent - my-project");

    const named = install({ sessionName: "fix bug" });
    await named.emit("session_start", { reason: "startup" });
    expect(named.setTitle).toHaveBeenLastCalledWith("Rad Agent - fix bug - my-project");
  });

  it("does nothing without a UI", async () => {
    const fake = install({ mode: "print" });
    await fake.emit("session_start", { reason: "startup" });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(fake.setTitle).not.toHaveBeenCalled();
  });

  it("re-applies on session_info_changed, agent_start and agent_settled", async () => {
    const fake = install();
    await fake.emit("session_start", { reason: "startup" });
    fake.setTitle.mockClear();
    fake.setSessionName("renamed");
    await fake.emit("session_info_changed", { name: "renamed" });
    await fake.emit("agent_start");
    await fake.emit("agent_settled", { aborted: false });
    expect(fake.setTitle).toHaveBeenCalledTimes(3);
    expect(fake.setTitle).toHaveBeenLastCalledWith("Rad Agent - renamed - my-project");
  });

  it.each(["startup", "new", "reload"])("re-asserts on a %s session start from unref'd timers", async (reason) => {
    const unrefd: unknown[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      const timer = realSetTimeout(...args);
      const unref = timer.unref.bind(timer);
      timer.unref = () => {
        unrefd.push(timer);
        return unref();
      };
      return timer;
    }) as typeof setTimeout);

    const fake = install();
    await fake.emit("session_start", { reason });
    expect(fake.setTitle).toHaveBeenCalledTimes(1);
    expect(unrefd).toHaveLength(TITLE_REASSERT_DELAYS_MS.length);

    await vi.advanceTimersByTimeAsync(61_000);
    expect(fake.setTitle).toHaveBeenCalledTimes(1 + TITLE_REASSERT_DELAYS_MS.length);
    vi.restoreAllMocks();
  });

  it("never touches an invalidated instance, while the new one keeps re-asserting", async () => {
    const a = install();
    await a.emit("session_start", { reason: "startup" });
    await vi.advanceTimersByTimeAsync(500);
    await a.emit("session_shutdown", { reason: "new" });
    a.invalidate();
    const callsAtShutdown = a.setTitle.mock.calls.length;

    const b = install();
    await b.emit("session_start", { reason: "new" });
    await expect(vi.advanceTimersByTimeAsync(61_000)).resolves.not.toThrow();

    expect(a.setTitle).toHaveBeenCalledTimes(callsAtShutdown);
    expect(b.setTitle).toHaveBeenCalledTimes(1 + TITLE_REASSERT_DELAYS_MS.length);
  });

  it("swallows a deferred callback whose ctx has gone stale", async () => {
    const fake = install();
    await fake.emit("session_start", { reason: "startup" });
    fake.invalidate();
    await expect(vi.advanceTimersByTimeAsync(61_000)).resolves.not.toThrow();
    expect(fake.setTitle).toHaveBeenCalledTimes(1);
  });
});

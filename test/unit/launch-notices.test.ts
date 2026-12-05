import { describe, expect, it, vi } from "vitest";
import { createLaunchNoticesExtension, gitBashPointer } from "../../src/host/launch-notices.js";
import { PRODUCT } from "../../src/product.js";

type Handler = (event: unknown, ctx: unknown) => void;

function setup(opts: { platform?: NodeJS.Platform; gitBash?: () => string | undefined; mode?: string; notifyThrows?: boolean }) {
  const handlers = new Map<string, Handler>();
  const stderr: string[] = [];
  const notify = vi.fn(() => {
    if (opts.notifyThrows) throw new Error("stale ctx");
  });
  createLaunchNoticesExtension({
    product: PRODUCT,
    platform: opts.platform ?? "win32",
    gitBash: opts.gitBash ?? (() => undefined),
    stderr: (line) => stderr.push(line),
  })({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as never);
  const ctx = { mode: opts.mode ?? "tui", ui: { notify } };
  const start = (reason = "startup") => handlers.get("session_start")!({ type: "session_start", reason }, ctx);
  const shutdown = () => handlers.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, ctx);
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  return { start, shutdown, flush, notify, stderr };
}

describe("launch notices", () => {
  it("shows the pointer via notify in TUI mode when Git Bash is missing", async () => {
    const t = setup({});
    t.start();
    await t.flush();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(gitBashPointer(PRODUCT), "warning");
    expect(gitBashPointer(PRODUCT)).toContain("winget install --id Git.Git -e --source winget");
    expect(t.stderr).toEqual([]);
  });

  it("writes to stderr outside TUI mode", async () => {
    const t = setup({ mode: "print" });
    t.start();
    await t.flush();
    expect(t.stderr).toEqual([gitBashPointer(PRODUCT)]);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it("shows nothing when Git Bash is found, off Windows, or on a non-startup session start", async () => {
    for (const t of [setup({ gitBash: () => "C:\\g\\bash.exe" }), setup({ platform: "linux" })]) {
      t.start();
      await t.flush();
      expect(t.notify).not.toHaveBeenCalled();
      expect(t.stderr).toEqual([]);
    }
    const reload = setup({});
    reload.start("reload");
    await reload.flush();
    expect(reload.notify).not.toHaveBeenCalled();
  });

  it("shows the pointer once", async () => {
    const t = setup({});
    t.start();
    t.start();
    await t.flush();
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it("swallows a throwing gitBash or ctx inside the deferred callback", async () => {
    const throwingLookup = setup({
      gitBash: () => {
        throw new Error("spawn failed");
      },
    });
    throwingLookup.start();
    const throwingCtx = setup({ notifyThrows: true });
    throwingCtx.start();
    await expect(throwingLookup.flush()).resolves.toBeUndefined();
    expect(throwingCtx.notify).toHaveBeenCalled();
  });

  it("skips the deferred notice after shutdown", async () => {
    const t = setup({});
    t.start();
    t.shutdown();
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
  });
});

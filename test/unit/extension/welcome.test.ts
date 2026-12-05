import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRadAgentExtension } from "../../../src/extension/index.js";
import { welcomeMarkerPath } from "../../../src/extension/welcome.js";
import { PRODUCT } from "../../../src/product.js";
import { createFakePi, fakeTheme, stripAnsi } from "./fake-pi.js";

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "rad-welcome-"));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

function launch(mode: "tui" | "rpc" | "print" | "json", reason: string, dir = stateDir) {
  const fake = createFakePi({ mode });
  createRadAgentExtension({
    product: PRODUCT,
    version: "0.1.0",
    piVersion: "1.8.0",
    stateDir: dir,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
  })(fake.pi);
  return fake.emit("session_start", { reason }).then(() => fake);
}

describe("welcome", () => {
  it("shows once across factory instances sharing a state folder, and records the marker", async () => {
    const first = await launch("tui", "startup");
    expect(first.custom).toHaveBeenCalledTimes(1);
    expect(first.custom.mock.calls[0]![1]).toEqual({ overlay: true });
    expect(JSON.parse(readFileSync(welcomeMarkerPath(stateDir), "utf8"))).toEqual({
      shownAt: "2026-01-02T03:04:05.000Z",
      version: "0.1.0",
    });

    const second = await launch("tui", "startup");
    expect(second.custom).not.toHaveBeenCalled();
  });

  it("does not show on reload, or in print, json and rpc modes, and leaves no marker", async () => {
    for (const [mode, reason] of [
      ["tui", "reload"],
      ["tui", "new"],
      ["print", "startup"],
      ["json", "startup"],
      ["rpc", "startup"],
    ] as const) {
      const fake = await launch(mode, reason);
      expect(fake.custom).not.toHaveBeenCalled();
    }
    expect(existsSync(welcomeMarkerPath(stateDir))).toBe(false);
  });

  it("still shows when the marker cannot be written, without throwing", async () => {
    const blocker = join(stateDir, "file");
    writeFileSync(blocker, "x");
    const fake = await launch("tui", "startup", join(blocker, "nested"));
    expect(fake.custom).toHaveBeenCalledTimes(1);
  });

  it("is dismissed by any key, fits narrow widths, and is not awaited", async () => {
    const fake = createFakePi({ mode: "tui" });
    let resolveCustom: () => void = () => {};
    fake.custom.mockImplementation(() => new Promise<void>((resolve) => (resolveCustom = resolve)));
    createRadAgentExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0", stateDir })(fake.pi);
    await fake.emit("session_start", { reason: "startup" });

    const done = vi.fn();
    const build = fake.custom.mock.calls[0]![0] as (...a: unknown[]) => {
      render(width: number): string[];
      handleInput(data: string): void;
    };
    const component = build({}, fakeTheme, {}, done);

    for (const width of [40, 80, 200]) {
      for (const line of component.render(width)) expect(stripAnsi(line).length).toBeLessThanOrEqual(width);
    }
    expect(component.render(80).map(stripAnsi).join("\n")).toContain("/login");

    expect(done).not.toHaveBeenCalled();
    component.handleInput("x");
    expect(done).toHaveBeenCalledTimes(1);
    resolveCustom();
  });

  it("swallows a rejected overlay", async () => {
    const fake = createFakePi({ mode: "tui" });
    fake.custom.mockImplementation(() => Promise.reject(new Error("stale")));
    createRadAgentExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0", stateDir })(fake.pi);
    await fake.emit("session_start", { reason: "startup" });
    await new Promise((resolve) => setImmediate(resolve));
  });
});

import { describe, expect, it } from "vitest";
import { createRadAgentExtension } from "../../../src/extension/index.js";
import { PRODUCT } from "../../../src/product.js";
import { createFakePi, fakeTheme, stripAnsi } from "./fake-pi.js";

function install(mode: "tui" | "rpc" | "print") {
  const fake = createFakePi({ mode });
  createRadAgentExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0", stateDir: "unused" })(fake.pi);
  return fake;
}

describe("header", () => {
  it("sets the header on every TUI session start", async () => {
    const fake = install("tui");
    await fake.emit("session_start", { reason: "reload" });
    await fake.emit("session_start", { reason: "new" });
    expect(fake.setHeader).toHaveBeenCalledTimes(2);
  });

  it("does not set the header outside the TUI", async () => {
    for (const mode of ["rpc", "print"] as const) {
      const fake = install(mode);
      await fake.emit("session_start", { reason: "reload" });
      expect(fake.setHeader).not.toHaveBeenCalled();
    }
  });

  it("renders the name, versions and a /login hint within every width", async () => {
    const fake = install("tui");
    await fake.emit("session_start", { reason: "reload" });
    const factory = fake.setHeader.mock.calls[0]![0] as (tui: unknown, theme: unknown) => {
      render(width: number): string[];
      invalidate(): void;
    };
    const component = factory({}, fakeTheme);

    const wide = component.render(100).map(stripAnsi);
    expect(wide[0]).toBe("");
    expect(wide[1]).toBe(`${PRODUCT.name}  v0.1.0  (pi 1.8.0)`);
    expect(wide[2]).toContain("/login");

    for (let width = 10; width <= 200; width++) {
      const lines = component.render(width);
      expect(lines).not.toBe(component.render(width));
      for (const line of lines) expect(stripAnsi(line).length).toBeLessThanOrEqual(width);
    }
    expect(() => component.invalidate()).not.toThrow();
  });
});

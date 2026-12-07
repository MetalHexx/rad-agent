import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRadAgentExtension } from "../../../src/extension/index.js";
import { createHeaderComponent, HEADER_HINT } from "../../../src/extension/header.js";
import { PRODUCT } from "../../../src/product.js";
import { BANNER, BANNER_WIDTH } from "../../../src/tui-components/banner.js";
import { createFakePi, fakeTheme, fakeThemeWithColour, stripAnsi } from "./fake-pi.js";

const TITLE = `${PRODUCT.name}  v0.1.0  (pi 1.8.0)`;
/** The line under the banner: the name is already in the art, so it carries only the versions. */
const VERSIONS = "v0.1.0  (pi 1.8.0)";

function install(mode: "tui" | "rpc" | "print") {
  const fake = createFakePi({ mode });
  createRadAgentExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0", stateDir: "unused" })(fake.pi);
  return fake;
}

const OPTIONS = { product: PRODUCT, version: "0.1.0", piVersion: "1.8.0" };

/** Any colour escape: 16-colour, bright, or 256 and 24-bit. Bold and other attributes are not colour. */
const COLOUR_ESCAPE = /\u001b\[(?:3[0-9]|4[0-9]|9[0-9]|10[0-9]|[34]8;)/;

// The header reads the environment to decide on colour, so a developer's own NO_COLOR or TERM must not leak in.
beforeEach(() => {
  vi.stubEnv("NO_COLOR", "");
  vi.stubEnv("TERM", "xterm-256color");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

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

  it("hands pi a component that draws the banner wide and the one-line title narrow, in pi's theme", async () => {
    const fake = install("tui");
    await fake.emit("session_start", { reason: "reload" });
    const factory = fake.setHeader.mock.calls[0]![0] as (tui: unknown, theme: unknown) => {
      render(width: number): string[];
      invalidate(): void;
    };
    const component = factory({}, fakeTheme);
    expect(component.render(100).map(stripAnsi)).toContain(VERSIONS);
    expect(component.render(60).map(stripAnsi)).toContain(TITLE);
    // The hint is styled by the theme pi passed in: the fake theme's "dim" is `[33m`.
    expect(component.render(100).at(-1)).toBe(fakeTheme.fg("dim", HEADER_HINT));
    expect(() => component.invalidate()).not.toThrow();
  });
});

describe("header: the banner", () => {
  it("shows the banner, then the versions and a /login hint, when there is room", () => {
    const lines = createHeaderComponent(OPTIONS, fakeThemeWithColour("truecolor")).render(100).map(stripAnsi);
    expect(lines).toHaveLength(1 + BANNER.length + 2);
    expect(lines[0]).toBe("");
    expect(lines.slice(1, 1 + BANNER.length)).toEqual(BANNER.map((row) => row.padEnd(BANNER_WIDTH)));
    // The name is in the art, so the line under it is only the versions.
    expect(lines[1 + BANNER.length]).toBe(VERSIONS);
    expect(lines.at(-1)).toBe(HEADER_HINT);
  });

  it("paints the banner in the brand colours, top accent to bottom highlight, and the versions in pi's grey", () => {
    const lines = createHeaderComponent(OPTIONS, fakeThemeWithColour("truecolor")).render(100);
    expect(lines[1]).toContain("38;2;230;63;240");
    expect(lines[BANNER.length]).toContain("38;2;46;230;255");
    // The versions are pi's own grey ("muted"), not a brand colour, which would vanish on a light theme.
    const versions = lines[1 + BANNER.length]!;
    expect(versions).toBe(fakeTheme.fg("muted", VERSIONS));
    expect(versions).not.toMatch(/\u001b\[[34]8;/);
  });

  it("uses 256 colours when pi's theme says that is all the terminal has", () => {
    const raw = createHeaderComponent(OPTIONS, fakeThemeWithColour("256color")).render(100).join("\n");
    expect(raw).toMatch(/\u001b\[38;5;\d+m/);
    expect(raw).not.toMatch(/\u001b\[38;2;/);
  });

  it("has no colour anywhere, pi's own included, when NO_COLOR is set, but keeps every word", () => {
    vi.stubEnv("NO_COLOR", "1");
    const component = createHeaderComponent(OPTIONS, fakeThemeWithColour("truecolor"));
    const wide = component.render(100);
    expect(wide.slice(1, 1 + BANNER.length)).toEqual(BANNER.map((row) => row.padEnd(BANNER_WIDTH)));
    expect(wide.join("\n")).not.toMatch(COLOUR_ESCAPE);
    expect(wide.map(stripAnsi)).toEqual(["", ...BANNER.map((row) => row.padEnd(BANNER_WIDTH)), VERSIONS, HEADER_HINT]);

    // The one-line title is bold, which survives a monochrome terminal, and nothing else.
    const narrow = component.render(40);
    expect(narrow.join("\n")).not.toMatch(COLOUR_ESCAPE);
    expect(narrow.map(stripAnsi)).toEqual(["", TITLE.slice(0, 40), HEADER_HINT]);
    expect(narrow[1]).toBe(fakeTheme.bold(TITLE.slice(0, 40)));
  });

  it("has no colour on a dumb terminal either", () => {
    vi.stubEnv("TERM", "dumb");
    const component = createHeaderComponent(OPTIONS, fakeThemeWithColour("truecolor"));
    for (const width of [100, 40]) expect(component.render(width).join("\n")).not.toMatch(COLOUR_ESCAPE);
  });

  it("falls back to the one-line title in a terminal narrower than the art", () => {
    const component = createHeaderComponent(OPTIONS, fakeTheme);
    for (const width of [BANNER_WIDTH - 1, 50, 30, 10]) {
      const lines = component.render(width).map(stripAnsi);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe("");
      expect(lines[1]).toBe(TITLE.slice(0, width));
      expect(lines[2]).toBe(HEADER_HINT.slice(0, width));
    }
    expect(component.render(BANNER_WIDTH).length).toBeGreaterThan(3);
  });

  it("falls back to the one-line title under another product name, whatever the width", () => {
    const renamed = { ...OPTIONS, product: { ...PRODUCT, name: "Other Agent" } };
    const component = createHeaderComponent(renamed, fakeTheme);
    for (const width of [200, 100, 66, 40]) {
      const lines = component.render(width).map(stripAnsi);
      expect(lines).toEqual(["", "Other Agent  v0.1.0  (pi 1.8.0)".slice(0, width), HEADER_HINT.slice(0, width)]);
    }
  });

  it("keeps every line within the width, hands back fresh arrays, and survives invalidate", () => {
    const component = createHeaderComponent(OPTIONS, fakeThemeWithColour("truecolor"));
    for (let width = 0; width <= 200; width++) {
      const lines = component.render(width);
      expect(lines).not.toBe(component.render(width));
      for (const line of lines) expect(stripAnsi(line).length).toBeLessThanOrEqual(width);
    }
    expect(() => component.invalidate()).not.toThrow();
  });

  it("does not let a caller who edits the rows it was given change the next render", () => {
    const component = createHeaderComponent(OPTIONS, fakeTheme);
    const first = component.render(100);
    first[1] = "scribbled";
    expect(component.render(100)[1]).not.toBe("scribbled");
  });
});

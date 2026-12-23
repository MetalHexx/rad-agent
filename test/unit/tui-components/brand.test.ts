import { describe, expect, it } from "vitest";
import {
  BRAND,
  BRAND_ROLES,
  createPainter,
  createPainterForTheme,
  detectColorMode,
  hexToRgb,
  mixRgb,
  parseBrand,
  rgbToAnsi256,
} from "../../../src/tui-components/brand.js";
import { cellsOf } from "../../support/cells.js";
import { stripAnsi } from "../extensions/fake-pi.js";

describe("brand.json", () => {
  it("defines every role as a #rrggbb hex", () => {
    for (const role of BRAND_ROLES) expect(BRAND.colors[role]).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("rejects a missing role or a malformed hex", () => {
    expect(() => parseBrand({})).toThrow(/"colors" object/);
    expect(() => parseBrand({ colors: { ...BRAND.colors, accent: "magenta" } })).toThrow(/colors\.accent/);
    const { panel: _panel, ...rest } = BRAND.colors;
    expect(() => parseBrand({ colors: rest })).toThrow(/colors\.panel/);
  });
});

describe("detectColorMode", () => {
  it("turns colour off for NO_COLOR (when not empty) and a dumb terminal", () => {
    expect(detectColorMode({ NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("none");
    expect(detectColorMode({ TERM: "dumb" })).toBe("none");
    expect(detectColorMode({ NO_COLOR: "", COLORTERM: "truecolor" })).toBe("truecolor");
  });

  it("uses pi's choice first, then COLORTERM, then 256 colours", () => {
    expect(detectColorMode({ COLORTERM: "truecolor" }, "256color")).toBe("256color");
    expect(detectColorMode({}, "truecolor")).toBe("truecolor");
    expect(detectColorMode({ COLORTERM: "24bit" })).toBe("truecolor");
    expect(detectColorMode({})).toBe("256color");
  });
});

describe("colour maths", () => {
  it("reads hex", () => {
    expect(hexToRgb("#8aa02a")).toEqual([0x8a, 0xa0, 0x2a]);
  });

  it("maps to the nearest 256-colour index", () => {
    expect(rgbToAnsi256([255, 0, 0])).toBe(196);
    expect(rgbToAnsi256([0, 0, 0])).toBe(16);
    expect(rgbToAnsi256([255, 255, 255])).toBe(231);
    // A mid grey is nearer the grey ramp than the cube.
    const grey = rgbToAnsi256([128, 128, 128]);
    expect(grey).toBeGreaterThanOrEqual(232);
    expect(grey).toBeLessThanOrEqual(255);
  });

  it("mixes linearly", () => {
    expect(mixRgb([0, 0, 0], [100, 200, 50], 0.5)).toEqual([50, 100, 25]);
  });
});

describe("createPainter", () => {
  it("emits 24-bit escapes and resets only the colour it set", () => {
    const paint = createPainter("truecolor");
    expect(paint.fg("accent", "hi")).toBe("\u001b[38;2;230;63;240mhi\u001b[39m");
    expect(paint.bg("panel", "hi")).toBe("\u001b[48;2;30;27;58mhi\u001b[49m");
  });

  it("emits 256-colour escapes when asked", () => {
    expect(createPainter("256color").fg("accent", "hi")).toMatch(/^\u001b\[38;5;\d+mhi\u001b\[39m$/);
  });

  it("emits nothing at all in none mode", () => {
    const paint = createPainter("none");
    expect(paint.fg("accent", "hi")).toBe("hi");
    expect(paint.bg("panel", "hi")).toBe("hi");
    expect(paint.gradient(["a", "b"], "accent", "highlight")).toEqual(["a", "b"]);
  });

  it("opens its colour again after anything inside that ended it", () => {
    const paint = createPainter("truecolor");
    const [open, panel] = ["\u001b[38;2;236;232;248m", "\u001b[48;2;30;27;58m"];
    for (const reset of ["\u001b[0m", "\u001b[m", "\u001b[39m", "\u001b[22;23;39m", "\u001b[31;0m"]) {
      expect(paint.fg("text", `a${reset}b`), JSON.stringify(reset)).toBe(`${open}a${reset}${open}b\u001b[39m`);
    }
    for (const reset of ["\u001b[0m", "\u001b[m", "\u001b[49m"]) {
      expect(paint.bg("panel", `a${reset}b`), JSON.stringify(reset)).toBe(`${panel}a${reset}${panel}b\u001b[49m`);
    }
    const nested = cellsOf(paint.bg("panel", paint.fg("text", `a${paint.fg("accent", `b${paint.quiet("c")}d`)}e`)));
    expect(new Set(nested.map((cell) => cell.bg))).toEqual(new Set(["2;30;27;58"]));
    expect(nested.map((cell) => cell.fg === "2;236;232;248")).toEqual([true, false, false, false, true]);
    expect(nested[1]!.fg).toBe(nested[3]!.fg);
  });

  it("leaves a code alone that ends no colour of its own, a palette number that looks like one included", () => {
    const paint = createPainter("truecolor");
    for (const code of ["\u001b[1m", "\u001b[49m", "\u001b[38;5;39m", "\u001b[38;2;0;39;0m", "\u001b[48;5;0m", "\u001b[0;31m"]) {
      expect(paint.fg("text", `a${code}b`), JSON.stringify(code)).toBe(`\u001b[38;2;236;232;248ma${code}b\u001b[39m`);
    }
    expect(paint.bg("panel", "a\u001b[39mb")).toBe("\u001b[48;2;30;27;58ma\u001b[39mb\u001b[49m");
  });

  it("makes its quiet grey from the brand's own text and panel colours", () => {
    const [r, g, b] = mixRgb(hexToRgb(BRAND.colors.text), hexToRgb(BRAND.colors.panel), 0.4);
    expect(createPainter("truecolor").quiet("hi")).toBe(`\u001b[38;2;${r};${g};${b}mhi\u001b[39m`);
    expect(createPainter("none").quiet("hi")).toBe("hi");
  });

  it("keeps bold in every mode, because it is not a colour", () => {
    for (const mode of ["truecolor", "256color", "none"] as const) {
      expect(createPainter(mode).bold("hi")).toBe("\u001b[1mhi\u001b[22m");
    }
  });

  it("blends a gradient from the first role to the second, top to bottom", () => {
    const lines = createPainter("truecolor").gradient(["a", "b", "c"], "accent", "highlight");
    expect(lines.map(stripAnsi)).toEqual(["a", "b", "c"]);
    expect(lines[0]).toContain("38;2;230;63;240");
    expect(lines[2]).toContain("38;2;46;230;255");
    expect(lines[1]).not.toBe(lines[0]);
  });

  it("takes colours as a parameter, so a user override can replace them", () => {
    const paint = createPainter("truecolor", { ...BRAND.colors, accent: "#000000" });
    expect(paint.fg("accent", "x")).toContain("38;2;0;0;0");
  });
});

describe("createPainterForTheme", () => {
  it("uses the colour mode pi's theme reports", () => {
    expect(createPainterForTheme({ getColorMode: () => "truecolor" }, {}).mode).toBe("truecolor");
    expect(createPainterForTheme({ getColorMode: () => "256color" }, { COLORTERM: "truecolor" }).mode).toBe("256color");
  });

  it("falls back to the environment when the theme has no opinion, or throws", () => {
    expect(createPainterForTheme({}, { COLORTERM: "truecolor" }).mode).toBe("truecolor");
    expect(createPainterForTheme({}, {}).mode).toBe("256color");
    const throwing = {
      getColorMode: () => {
        throw new Error("stale");
      },
    };
    expect(createPainterForTheme(throwing, { COLORTERM: "24bit" }).mode).toBe("truecolor");
  });

  it("draws no colour when NO_COLOR is set, whatever the theme says", () => {
    expect(createPainterForTheme({ getColorMode: () => "truecolor" }, { NO_COLOR: "1" }).mode).toBe("none");
    expect(createPainterForTheme({ getColorMode: () => "truecolor" }, { TERM: "dumb" }).mode).toBe("none");
  });
});

import { readFileSync } from "node:fs";

/**
 * The product's brand colours. They live in `brand.json` at the repo root, and UI code never
 * hard-codes a hex value: it asks for a role from here. (A user-changeable theme can later merge an
 * override over these defaults, because they arrive as one object.)
 */
export type BrandRole = "primary" | "accent" | "highlight" | "secondary" | "text" | "background" | "panel";

export const BRAND_ROLES: readonly BrandRole[] = [
  "primary",
  "accent",
  "highlight",
  "secondary",
  "text",
  "background",
  "panel",
];

export type BrandColors = Record<BrandRole, string>;

export interface Brand {
  colors: BrandColors;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Checks the shape of a parsed `brand.json`: every role present, each a `#rrggbb` hex. */
export function parseBrand(value: unknown): Brand {
  const colors = (value as { colors?: Record<string, unknown> } | null)?.colors;
  if (!colors || typeof colors !== "object") throw new Error('brand.json must have a "colors" object');
  for (const role of BRAND_ROLES) {
    const hex = colors[role];
    if (typeof hex !== "string" || !HEX.test(hex)) {
      throw new Error(`brand.json: colors.${role} must be a #rrggbb hex, got ${JSON.stringify(hex)}`);
    }
  }
  return { colors: colors as BrandColors };
}

export const BRAND: Brand = parseBrand(JSON.parse(readFileSync(new URL("../../brand.json", import.meta.url), "utf8")));

/** How much colour the terminal gets: 24-bit, the 256-colour palette, or none at all. */
export type ColorMode = "truecolor" | "256color" | "none";

/**
 * Picks the colour mode. `NO_COLOR` (set and not empty) and `TERM=dumb` mean none. Otherwise
 * `preferred` (pi's own detection, from its theme) wins, then `COLORTERM`, then 256 colours.
 */
export function detectColorMode(
  env: NodeJS.ProcessEnv = process.env,
  preferred?: "truecolor" | "256color",
): ColorMode {
  if (env["NO_COLOR"]) return "none";
  if (env["TERM"] === "dumb") return "none";
  if (preferred) return preferred;
  const colorterm = (env["COLORTERM"] ?? "").toLowerCase();
  return colorterm === "truecolor" || colorterm === "24bit" ? "truecolor" : "256color";
}

export type Rgb = readonly [number, number, number];

export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
}

/** The nearest xterm-256 palette index: the 6x6x6 colour cube, or the grey ramp when it is closer. */
export function rgbToAnsi256([r, g, b]: Rgb): number {
  const level = (v: number) => Math.round(v / 51);
  const cube = (v: number) => level(v) * 51;
  const index = 16 + 36 * level(r) + 6 * level(g) + level(b);
  const grey = Math.min(23, Math.max(0, Math.round((r + g + b) / 3 / 10.625 - 0.7)));
  const greyValue = 8 + grey * 10;
  const distance = (x: number, y: number, z: number) => (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2;
  return distance(greyValue, greyValue, greyValue) < distance(cube(r), cube(g), cube(b)) ? 232 + grey : index;
}

export function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  return from.map((v, i) => Math.round(v + (to[i]! - v) * amount)) as unknown as Rgb;
}

function sequence(kind: "fg" | "bg", rgb: Rgb, mode: ColorMode): string {
  if (mode === "none") return "";
  const base = kind === "fg" ? 38 : 48;
  return mode === "truecolor" ? `\u001b[${base};2;${rgb[0]};${rgb[1]};${rgb[2]}m` : `\u001b[${base};5;${rgbToAnsi256(rgb)}m`;
}

const RESET_FG = "\u001b[39m";
const RESET_BG = "\u001b[49m";

/** Paints text in brand colours. A foreground reset leaves any surrounding background in place. */
export interface Painter {
  readonly mode: ColorMode;
  fg(role: BrandRole, text: string): string;
  bg(role: BrandRole, text: string): string;
  /** Bold is not a colour, so it stays on in every mode: it is how emphasis survives a monochrome terminal. */
  bold(text: string): string;
  /** One colour per line, blending from one role to another from the first line to the last. */
  gradient(lines: readonly string[], from: BrandRole, to: BrandRole): string[];
}

export function createPainter(mode: ColorMode, colors: BrandColors = BRAND.colors): Painter {
  const rgb = (role: BrandRole) => hexToRgb(colors[role]);
  return {
    mode,
    fg: (role, text) => (mode === "none" ? text : `${sequence("fg", rgb(role), mode)}${text}${RESET_FG}`),
    bg: (role, text) => (mode === "none" ? text : `${sequence("bg", rgb(role), mode)}${text}${RESET_BG}`),
    bold: (text) => `\u001b[1m${text}\u001b[22m`,
    gradient: (lines, from, to) =>
      lines.map((line, i) => {
        if (mode === "none") return line;
        const amount = lines.length > 1 ? i / (lines.length - 1) : 0;
        return `${sequence("fg", mixRgb(rgb(from), rgb(to), amount), mode)}${line}${RESET_FG}`;
      }),
  };
}

/** The part of pi's theme the painter reads. Structural, so this folder never imports pi. */
export interface ThemeColorInfo {
  getColorMode?: () => "truecolor" | "256color";
}

/**
 * A painter for the terminal pi is running in: pi's own reading of its colour support (from its theme) decides
 * between 24-bit and 256 colours, and `NO_COLOR` or `TERM=dumb` still win. A theme that throws counts as no opinion.
 */
export function createPainterForTheme(theme: ThemeColorInfo, env: NodeJS.ProcessEnv = process.env): Painter {
  let preferred: "truecolor" | "256color" | undefined;
  try {
    preferred = theme.getColorMode?.();
  } catch {
    preferred = undefined;
  }
  return createPainter(detectColorMode(env, preferred));
}

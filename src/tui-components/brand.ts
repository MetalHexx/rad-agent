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

type Layer = "fg" | "bg";

/** The code that ends a layer's colour, and the codes that have a say in it: a full reset, the end, or a colour. */
const LAYERS: Record<Layer, { set: number; end: string; codes: RegExp }> = {
  fg: { set: 38, end: "39", codes: /^(?:0*|3\d|9[0-7])$/ },
  bg: { set: 48, end: "49", codes: /^(?:0*|4\d|10[0-7])$/ },
};

function sequence(layer: Layer, rgb: Rgb, mode: Exclude<ColorMode, "none">): string {
  const { set } = LAYERS[layer];
  return mode === "truecolor" ? `\u001b[${set};2;${rgb[0]};${rgb[1]};${rgb[2]}m` : `\u001b[${set};5;${rgbToAnsi256(rgb)}m`;
}

const STYLE = /\u001b\[([\d;]*)m/g;
/** A colour by number: what follows the 38 or 48 is no code of its own. */
const BY_NUMBER = /\b([34]8);(?:5;\d+|2;\d+;\d+;\d+)/g;

/** Whether a sequence's codes leave the layer without a colour, so that the terminal's own shows. The last one with a say decides. */
function ends(layer: Layer, codes: string): boolean {
  const last = codes.replace(BY_NUMBER, "$1").split(";").findLast((code) => LAYERS[layer].codes.test(code));
  return last !== undefined && (/^0*$/.test(last) || last === LAYERS[layer].end);
}

type Style = (text: string) => string;

/**
 * Paints text in one colour. The colour is opened again after anything inside that ends it: another painted piece, or
 * the full reset that pi puts after a line it cuts. Without that, the rest of the line would show the terminal's own.
 */
function inColour(layer: Layer, rgb: Rgb, mode: ColorMode): Style {
  if (mode === "none") return (text) => text;
  const open = sequence(layer, rgb, mode);
  const close = `\u001b[${LAYERS[layer].end}m`;
  return (text) => `${open}${text.replace(STYLE, (code, codes: string) => (ends(layer, codes) ? `${code}${open}` : code))}${close}`;
}

/** How far the quiet grey is from the brand's text colour toward its panel colour: secondary, and still easy to read there. */
const QUIET = 0.4;

/** Paints text in brand colours. Painted text can hold other painted text: each layer comes back where the inner one ends. */
export interface Painter {
  readonly mode: ColorMode;
  fg(role: BrandRole, text: string): string;
  bg(role: BrandRole, text: string): string;
  /** Secondary text on a panel: a grey made of the brand's own text and panel colours. */
  quiet(text: string): string;
  /** Bold is not a colour, so it stays on in every mode: it is how emphasis survives a monochrome terminal. */
  bold(text: string): string;
  /** One colour per line, blending from one role to another from the first line to the last. */
  gradient(lines: readonly string[], from: BrandRole, to: BrandRole): string[];
}

export function createPainter(mode: ColorMode, colors: BrandColors = BRAND.colors): Painter {
  const rgb = (role: BrandRole): Rgb => hexToRgb(colors[role]);
  const byRole = (layer: Layer) => Object.fromEntries(BRAND_ROLES.map((role) => [role, inColour(layer, rgb(role), mode)])) as Record<BrandRole, Style>;
  const [fg, bg] = [byRole("fg"), byRole("bg")];
  return {
    mode,
    fg: (role, text) => fg[role](text),
    bg: (role, text) => bg[role](text),
    quiet: inColour("fg", mixRgb(rgb("text"), rgb("panel"), QUIET), mode),
    bold: (text) => `\u001b[1m${text}\u001b[22m`,
    gradient: (lines, from, to) =>
      lines.map((line, i) => inColour("fg", mixRgb(rgb(from), rgb(to), lines.length > 1 ? i / (lines.length - 1) : 0), mode)(line)),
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

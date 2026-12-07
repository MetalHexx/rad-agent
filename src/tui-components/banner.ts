import type { Painter } from "./brand.js";

/**
 * The "Rad Agent" banner in the Graffiti figlet font, as static text, so nothing needs figlet at run time.
 * To regenerate: `npm install figlet` in a scratch folder, then
 * `figlet.textSync("Rad Agent", { font: "Graffiti" })`, trimming trailing spaces from each line.
 * Plain ASCII, 66 columns by 6 rows.
 */
/** The product name the banner spells. The banner is drawn only while the product still has this name. */
export const BANNER_FOR = "Rad Agent";

export const BANNER: readonly string[] = [
  "__________             .___    _____                         __",
  "\\______   \\_____     __| _/   /  _  \\    ____   ____   _____/  |_",
  " |       _/\\__  \\   / __ |   /  /_\\  \\  / ___\\_/ __ \\ /    \\   __\\",
  " |    |   \\ / __ \\_/ /_/ |  /    |    \\/ /_/  >  ___/|   |  \\  |",
  " |____|_  /(____  /\\____ |  \\____|__  /\\___  / \\___  >___|  /__|",
  "        \\/      \\/      \\/          \\//_____/      \\/     \\/",
];

export const BANNER_WIDTH: number = Math.max(...BANNER.map((line) => line.length));

/** True when the banner may be drawn: the product still has the name it spells, and `columns` has room for it. */
export function bannerFits(productName: string, columns: number): boolean {
  return productName === BANNER_FOR && columns >= BANNER_WIDTH;
}

/**
 * The banner's rows, each padded to the banner's width, indented, and painted with a gradient from the brand's
 * `accent` (top) to `highlight` (bottom). With no colour (`NO_COLOR`) the rows are the plain art.
 */
export function renderBanner(paint: Painter, indent = 0): string[] {
  const rows = BANNER.map((line) => line.padEnd(BANNER_WIDTH));
  const lead = " ".repeat(Math.max(0, indent));
  return paint.gradient(rows, "accent", "highlight").map((row) => `${lead}${row}`);
}

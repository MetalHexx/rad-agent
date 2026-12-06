/**
 * The "Rad Agent" banner in the Graffiti figlet font, as static text, so nothing needs figlet at run time.
 * To regenerate: `npm install figlet` in a scratch folder, then
 * `figlet.textSync("Rad Agent", { font: "Graffiti" })`, trimming trailing spaces from each line.
 * Plain ASCII, 66 columns by 6 rows.
 */
/** The product name the banner spells. The welcome draws the banner only while the product still has this name. */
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

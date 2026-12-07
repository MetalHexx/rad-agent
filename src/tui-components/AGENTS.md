# src/tui-components

Drawing helpers that pi lacks and that know nothing of pi: the brand painter and the banner.

## Owns

- `brand.ts`: loads `brand.json`, picks the colour mode (24-bit, 256 or none), and paints text, backgrounds and gradients by role.
- `banner.ts`: the static "Rad Agent" art, `bannerFits` (name and width check) and `renderBanner` (gradient, indented).

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder). Take what you need from a theme as a small structural type, like `ThemeColorInfo`.
- Ask the painter for a role (`accent`, `highlight`, ...). Never write a hex value; a colour change is a one-line edit to `brand.json`.
- `NO_COLOR` (set, not empty) and `TERM=dumb` mean no colour at all. Meaning is never carried by colour alone.
- Pure and cheap: no I/O beyond reading `brand.json` once, and no state between calls.
- Extract a helper here only when a second screen needs it; code used by one screen stays in that screen.

## Pitfalls

- `brand.json` is read from `../../brand.json`, which resolves from both `src/tui-components` and `dist/tui-components`. Moving these files breaks one of the two; the build stages `brand.json` next to `dist`.
- The banner is 66 columns by 6 rows, plain ASCII, in the product's name only. Regenerating it needs figlet in a scratch folder (the file header says how); update `BANNER_FOR` after a rename.
- The banner's cyan end fades on a light terminal theme, which is accepted. Text with no panel behind it should use pi's grey, not a brand colour.

## Tests

`test/unit/tui-components/{brand,banner}.test.ts`; both run without a build. Header and welcome tests in `test/unit/extension/` cover how the screens use them.

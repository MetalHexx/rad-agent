# src/tui-components

Drawing helpers and screens that know nothing of pi: the brand painter, the banner, and the header and welcome screens the built-in extensions in `src/extensions` put on show.

## Owns

- `brand.ts`: loads `brand.json`, picks the colour mode (24-bit, 256 or none), and paints text, backgrounds and gradients by role.
- `banner.ts`: the static "Rad Agent" art, `bannerFits` (name and width check) and `renderBanner` (gradient, indented).
- `header.ts`: `createHeaderComponent`, the startup header, with its structural `HeaderTheme` and `HEADER_HINT`.
- `welcome.ts`: `createWelcomeComponent`, the sign-in window, and `WELCOME_OVERLAY_OPTIONS` (where pi places it).
- `panel/`: `createPanelComponent`, a framed window with a title, facts, a briefing, a scrolling document and actions; it knows nothing of intents. `index.ts` is the component and `PANEL_OVERLAY_OPTIONS`; `frame.ts`, `facts.ts`, `briefing.ts`, `document.ts` and `actions.ts` draw its parts; `text-kit.ts` is the `TextKit` the host supplies (width, cut, wrap, markdown) and the `PLAIN_KIT` fallback.
- `title.ts`: `formatTitle`, the terminal title text.
- `text.ts`: ASCII-only `truncate` and `wrap`, so a string's length is its width in terminal columns.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder). Take what you need from a theme as a small structural type, like `ThemeColorInfo`.
- Ask the painter for a role (`accent`, `highlight`, ...). Never write a hex value; a colour change is a one-line edit to `brand.json`.
- `NO_COLOR` (set, not empty) and `TERM=dumb` mean no colour at all. Meaning is never carried by colour alone.
- The panel draws the document as given: its caller passes text that is already safe, and the panel cleans nothing. Anything from pi's drawing package arrives only through a `TextKit`, as strings.
- Pure and cheap: no I/O beyond reading `brand.json` once, and no state between calls.
- pi-free screens for the built-ins live here; a helper used by one screen stays in that screen's file.

## Pitfalls

- The welcome is centred over the header's lower rows (versions and hint) while it is up. That is expected; the header alone shows after one key.
- `brand.json` is read from `../../brand.json`, which resolves from both `src/tui-components` and `dist/tui-components`. Moving these files breaks one of the two; the build stages `brand.json` next to `dist`.
- The banner is 66 columns by 6 rows, plain ASCII, in the product's name only. Regenerating it needs figlet in a scratch folder (the file header says how); update `BANNER_FOR` after a rename.
- The banner's cyan end fades on a light terminal theme, which is accepted. Text with no panel behind it should use pi's grey, not a brand colour.

## Tests

`test/unit/tui-components/{brand,banner,panel,text-kit}.test.ts`, all without a build; `test/integration/text-kit.integration.test.ts` runs the real kit from `dist/`. Header and welcome render tests are in `test/unit/extensions/`, next to the shells that use them.

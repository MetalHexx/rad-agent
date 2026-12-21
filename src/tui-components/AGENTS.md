# src/tui-components

Drawing helpers and screens that know nothing of pi: the brand painter, the banner, and the header and welcome screens the built-in extensions in `src/extensions` put on show.

## Owns

- `brand.ts`: loads `brand.json`, picks the colour mode (24-bit, 256 or none), and paints text, backgrounds and gradients by role.
- `banner.ts`: the static "Rad Agent" art, `bannerFits` (name and width check) and `renderBanner` (gradient, indented).
- `header.ts`: `createHeaderComponent`, the startup header, with its structural `HeaderTheme`.
- `welcome.ts`: `createWelcomeComponent`, the sign-in window, and `WELCOME_OVERLAY_OPTIONS` (where pi places it).
- `panel/`: `createPanelComponent`, a framed window with a title, fields, perhaps a message, one scrolling body and actions; it knows nothing of intents. `content.ts` is what it shows, as data (fields and blocks with tones, no colour); `index.ts` the layout, the keys and `PANEL_OVERLAY_OPTIONS`; `look.ts` every colour, the Markdown's included; `fields.ts`, `body.ts` (blocks, and the space between them), `lines.ts`, `markdown.ts`, `actions.ts` and `frame.ts` draw the parts; `scroll.ts` keeps the place; `plain.ts` is the same content as text. `text-kit.ts` is the `TextKit` the host supplies (width, cut, wrap, markdown) and the `PLAIN_KIT` fallback.
- `title.ts`: `formatTitle`, the terminal title text.
- `text.ts`: ASCII-only `truncate` and `wrap`, so a string's length is its width in terminal columns.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder). Take what you need from a theme as a small structural type, like `ThemeColorInfo`.
- Ask the painter for a role (`accent`, `highlight`, ...). Never write a hex value; a colour change is a one-line edit to `brand.json`.
- `NO_COLOR` (set, not empty) and `TERM=dumb` mean no colour at all. Meaning is never carried by colour alone.
- The panel draws what it is given: its caller passes text that is already safe, and the panel cleans nothing. Anything from pi's drawing package arrives only through a `TextKit`, as strings.
- Markdown is drawn only when it says every word and number of its source, in order, and none besides; otherwise the source is shown (`panel/markdown.ts`). Markdown has too many ways to leave something out to know them all, so don't add a pattern for one: this check is what holds. Only its marks may go, those of emphasis included.
- pi's drawing takes seconds for a few hundred characters nested or marked up to be slow. Such a text is shown as its source without drawing it once (`isSlow`).
- The panel fills its own background, so every character on it is painted by `look.ts` in the brand's colours, never pi's: a light theme's dark text would vanish there. Wrap plain text first and paint each row after, so no colour reaches the frame.
- A shorter window costs the panel first its blank lines, then the fields' fixed place, then its frame (`STEPS`), chosen by the rows the body still gets and never by the window's height. The message stays put until the frame goes and then leads what scrolls; the chosen button always shows.
- Pure and cheap: no I/O beyond reading `brand.json` once. The only state is a panel's own: its scroll place, its chosen button and what it drew last.
- pi-free screens for the built-ins live here; a helper used by one screen stays in that screen's file.

## Pitfalls

- The welcome is centred over the header's lower rows (the versions line too) while it is up. That is expected; the header alone shows after one key.
- `brand.json` is read from `../../brand.json`, which resolves from both `src/tui-components` and `dist/tui-components`. Moving these files breaks one of the two; the build stages `brand.json` next to `dist`.
- The banner is 66 columns by 6 rows, plain ASCII, in the product's name only. Regenerating it needs figlet in a scratch folder (the file header says how); update `BANNER_FOR` after a rename.
- The banner's cyan end fades on a light terminal theme, which is accepted. Text with no panel behind it should use pi's grey, not a brand colour; notices are the exception (`say` in `src/extensions/dialogs.ts`).

- pi cuts an overlay off at the bottom past the smaller of `maxHeight` and the window inside its margins. The panel is as tall as those margins allow, so any `maxHeight` under 100% loses its frame, then its buttons, in a tall window.
- pi's `truncateToWidth` ends a cut line with a full reset, and a wrapped line can end with its bold still on. The painter opens its colours again after a reset, and `look.drawn` ends what is left on.

## Tests

`test/unit/tui-components/*.test.ts`, all without a build; `test/integration/text-kit.integration.test.ts` runs the real kit from `dist/` and opens the panel on pi's own screen (the fill, and pi's cut). Header and welcome render tests are in `test/unit/extensions/`, next to the shells that use them.

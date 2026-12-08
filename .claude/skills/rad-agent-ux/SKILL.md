---
name: rad-agent-ux
description: How Rad Agent's look and feel is built and where UI code lives. Use when building or changing anything the user sees in the terminal (header, welcome, banner, colours, notices, installer output, a new screen), or when deciding where shared UI code goes.
---

# Rad Agent UX

Rad Agent is **pi with a thin brand on top**. Be a good guest: add identity, not weight. pi owns the screen, the
editor, the keys and the theme. We add a name, a banner, a few colours and a clear first minute.

## Principles

1. **Calm and short.** Say what, why and what next, in plain words. No decoration that carries no information.
2. **pi first.** Climb only as far as you must: `ctx.ui` calls (notify, title, status) → header/footer/widget
   factories → `ctx.ui.custom` (overlays). Never build a second renderer. For generic UI (measuring width, lists,
   boxes) pi-tui is the tool; do not rebuild it here. (We do not import pi-tui yet: see "Where things live".)
3. **Brand by role, never by hex.** Ask the painter for `accent`, `highlight` and so on. Colours live in
   `brand.json`; names live in `product.json`. Use brand colours for identity moments (banner, welcome frame) and
   pi's theme for everything else, so the user's own theme still rules their screen.
4. **Never meaning by colour alone.** It must read with `NO_COLOR=1`, `TERM=dumb`, a high-contrast theme and a
   screen reader. Bold survives monochrome; colour does not. With no colour support, draw none: pi's own theme
   colours ignore `NO_COLOR`, so code that uses them checks the painter's mode first (the header does).
5. **Fit every width, and fall back instead of clipping.** Every rendered line is at most `width` columns.
   A terminal too narrow for the art (the header, the welcome) or too short for it (the welcome, which also
   checks rows) gets the one-line title, never a cut-off picture.
6. **Light and dark both work.** Text with no panel behind it uses pi's theme colours (grey, bold), not a
   brand "text" colour. Pi's themes are chosen by pi, so very faint greys can still be faint on a light terminal. Where a brand colour fades on a light theme (the banner's cyan end), say so in the docs.
   `theme.appearance` is `"dark"` or `"light"` when you need to decide.
7. **Never block.** Nothing waits on the user to start. One key dismisses anything modal (the welcome takes that
   first key, and typing goes to the editor from the next one). The welcome follows sign-in state, not a marker
   file: it shows only while no model provider is usable.
8. **The name stays available as text.** Art is not searchable and screen readers skip it, so the product name
   also appears as plain text somewhere on screen (the terminal title, the one-line fallback, the welcome's first
   sentence). Under the art itself, repeating it is not needed. Known gap: in a wide terminal after the first
   launch, the art is the only mention of the name on screen, and a screen reader reads it as punctuation.

## Where things live

- `src/tui-components/`: what pi lacks (the brand painter, the banner) and the screens themselves: every
  `create…Component(deps)`, plus `formatTitle`. **Imports nothing from pi, not even types**
  (`test/unit/host-boundary.test.ts` enforces it), so it works with any theme.
- `src/extensions/<name>/`: one folder per built-in, a thin shell that wires a screen into pi. Screens
  (`create…Component`) live in `src/tui-components/`, so they can be tested without pi.
- **Extract on the second user.** Code used by one screen stays in that screen. No component kit for one caller.
- pi-tui is parked: our extensions are handed to pi as an inline factory, so importing pi-tui directly might
  load a second copy (pi's packages doc warns that a physical copy of a host-provided package can duplicate classes;
  whether an inline factory hits that is untested), and the boundary test forbids it. Test before changing that.

## Before calling it done

- Unit tests at a narrow width, a wide width and `NO_COLOR`.
- The by-eye checklist in `docs/maintaining.md` ("Before the first release").
- A departure from the requirements (for example a brand colour where pi's theme was specified) goes in the
  project notebook as a decision.

## pi docs worth reading first

- [Terminal UI](https://docs.pi.dev/latest/tui): the component model, themes, keeping rendering responsive.
- [Extensions](https://docs.pi.dev/latest/extensions): custom UI, header, footer, widgets, overlays.
- [Themes](https://docs.pi.dev/latest/themes): colour roles and light/dark appearance.
- [Terminal setup](https://docs.pi.dev/latest/terminal-setup): what terminals support.
- [Packages](https://docs.pi.dev/latest/packages): what an extension may import, and the duplicate-copy warning.

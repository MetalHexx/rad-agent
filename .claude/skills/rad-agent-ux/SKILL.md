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
   screen reader. Bold survives monochrome; colour does not.
5. **Fit every width, and fall back instead of clipping.** Every rendered line is at most `width` columns.
   Too narrow or too short for the art means the one-line title, never a cut-off picture.
6. **Light and dark both work.** Text with no panel behind it uses the terminal's own colour, not a brand
   "text" colour. Where a brand colour fades on a light theme (the banner's cyan end), say so in the docs.
   `theme.appearance` is `"dark"` or `"light"` when you need to decide.
7. **Never block.** One key dismisses anything modal. Typing always works. Mark once-only things (the welcome) when
   first drawn, not when scheduled.
8. **The name stays available as text.** Art is not searchable and screen readers skip it, so the product name
   also appears as plain text somewhere on screen (the terminal title, the one-line fallback, the welcome's first
   sentence). Under the art itself, repeating it is not needed.

## Where things live

- `src/ui/`: only what pi lacks (the brand painter, the banner). **Imports nothing from pi, not even types**
  (`test/unit/host-boundary.test.ts` enforces it), so it works with any theme.
- `src/extension/`: wiring. Each piece is a pure `create…Component(deps)` plus a thin `register…(pi, opts)`, so it
  can be tested without pi.
- **Extract on the second user.** Code used by one screen stays in that screen. No component kit for one caller.
- pi-tui is parked: our extension is handed to pi as an inline factory, so importing pi-tui directly would probably
  load a second copy (pi warns this duplicates classes), and the boundary test forbids it. Test before changing that.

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

# src/extension

The built-in pi extension every build ships: the startup header, the terminal title and the first-launch welcome. Uses pi's public extension API only.

## Owns

- `index.ts` registers the three pieces. `header.ts` and `welcome.ts` each pair a pure `create…Component(deps)` with a thin `register…(pi, opts)`; `title.ts` has `formatTitle` and `registerTitle`.
- `text.ts`: ASCII-only `truncate` and `wrap`, so a string's length is its width in terminal columns.
- The welcome's once-only marker, `<state>/builtin/welcome.json`.

## Rules

- Type-only imports from pi (`import type`). Loading pi at runtime is `src/host`'s job; the boundary test fails otherwise.
- Draw with `src/tui-components` for identity (banner, brand colours) and pi's theme for everything else. Read the `rad-agent-ux` skill before changing what the user sees.
- Every rendered line is at most `width` columns; fall back to the one-line title instead of clipping.
- With `NO_COLOR` or `TERM=dumb`, draw no colour at all, pi's theme colours included (pi's own theme code ignores `NO_COLOR`).
- Never block startup: do not await an overlay inside a handler (pi awaits handlers), and write once-only markers when the window is first drawn, not when scheduled.
- Keep source strings ASCII.

## Pitfalls

- pi rewrites the terminal title after `session_start` handlers and after slow startup checks, so `title.ts` re-asserts it on a timer. Clear those timers on `session_shutdown`: a stale one throws inside pi's fatal `uncaughtException` handler.
- On first launch the welcome is centred over the header's lower rows (versions and hint). That is expected; the header alone shows after one key.
- Per-session state belongs in the factory's closure, not in module scope; pi resets extension UI on reload and `/new`.
- The banner is static art for the name "Rad Agent". Under another product name both header and welcome fall back to the one-line title.

## Tests

`test/unit/extension/` with `fake-pi.ts` (a fake pi and fake themes). The first-launch and second-launch screens are checked in a real terminal by `test/integration/tui.integration.test.ts` (Linux and macOS only). The by-eye checklist is in `docs/maintaining.md`.

# src/extensions

The built-in pi extensions every build ships, one folder each: `branding` (the startup header and the terminal title), `welcome` (the sign-in window, shown while no model provider is usable), `repo-registry`, `team` and `work`. Each is a thin shell over pi's public extension API. The last three have a guide of their own: [repo-registry](repo-registry/AGENTS.md), [team](team/AGENTS.md), [work](work/AGENTS.md).

## Owns

- `branding/index.ts`: `createBrandingExtension` registers the header and the title, and keeps the title's re-assert timers (`TITLE_REASSERT_DELAYS_MS`).
- `welcome/index.ts`: `createWelcomeExtension` and `noUsableProvider`, which reads pi's startup snapshot: `ctx.model` (when nothing is chosen pi reports a placeholder with provider, id and api all `"unknown"`, never `undefined`) and `ctx.modelRegistry.getAvailable()`.
- `dialogs.ts`: `say`, the one notice of `team` and `work`, guarded, with info painted in the brand's colours in the terminal only; and `dialogsOf`, pi's dialogs as the team's `Dialogs`. `settle-change.ts`: `settleChange`, what comes after a change to the shared repo was opened (approve now, leave it, merge), for `/team` and the team's instructions alike.
- The host lists each factory in `src/host/run.ts` as a built-in (`builtin:branding`, `builtin:welcome`, `builtin:repo-registry`, `builtin:team`, `builtin:work`); `-builtin:welcome` switches one off. A name must not collide with pi's own built-ins.

## Rules

- Type-only imports from pi (`import type`). Loading pi at runtime is `src/host`'s job; the boundary test fails otherwise.
- Logic and screens live outside the extension folder: `src/tui-components/` for what is drawn (`create...Component`, `formatTitle`), `src/<concern>/` for anything else. A shell only subscribes to events and hands the screen to pi.
- Draw with `src/tui-components` for identity (banner, notices) and for a window with a fill of its own, and with pi's theme for everything else. Read the `rad-agent-ux` skill before changing what the user sees.
- Never block startup: pi awaits `session_start` handlers, so do not await an overlay in one, and wrap every read of `ctx` in `try`/`catch`.
- Guard `ctx.ui.notify` (`say` does) and similar calls: after `/new` and `/reload` an old context is stale and throws.
- Per-session state belongs in the factory's closure, not in module scope; pi resets extension UI on reload and `/new`.
- Keep source strings ASCII.

## Pitfalls

- pi rewrites the terminal title after `session_start` handlers and after slow startup checks, so `branding` re-asserts it on a timer. Clear those timers on `session_shutdown`: a stale one throws inside pi's fatal `uncaughtException` handler.
- With nothing signed in, the welcome is centred over the header's lower rows (the versions line too). That is expected; the header alone shows after one key.
- The welcome keeps no marker. A `<state>/builtin/welcome.json` from an earlier version is ignored and never deleted.
- The banner is static art for the name "Rad Agent". Under another product name both header and welcome fall back to the one-line title.

## Tests

- `test/unit/extensions/` with `fake-pi.ts`: a fake pi, fake themes and `personAt`, a person who answers the dialogs from queues and whose screens are kept. It has a usable provider by default, so welcome tests pass `model: PI_NO_MODEL, available: []`.
- `welcome.integration.test.ts` runs real pi with a probe extension, so the no-provider check is proven without a pty.
- The no-provider and signed-in screens are checked in a real terminal by `test/integration/tui.integration.test.ts` (Linux and macOS only).
- The by-eye checklist is in the release skill: `.claude/skills/release/references/by-eye-checks.md`.

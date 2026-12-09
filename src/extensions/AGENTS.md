# src/extensions

The built-in pi extensions every build ships, one folder each: `branding` (the startup header and the terminal title), `welcome` (the sign-in window, shown while no model provider is usable) and `repo-registry` (the repo registry's prompt section, query tools, bind tool and `/repo-registry` command). Each is a thin shell over pi's public extension API.

## Owns

- `branding/index.ts`: `createBrandingExtension` registers the header and the title, and keeps the title's re-assert timers (`TITLE_REASSERT_DELAYS_MS`).
- `welcome/index.ts`: `createWelcomeExtension` and `noUsableProvider`, which reads pi's startup snapshot: `ctx.model` (when nothing is chosen pi reports a placeholder with provider, id and api all `"unknown"`, never `undefined`) and `ctx.modelRegistry.getAvailable()`.
- `repo-registry/index.ts`: `createRepoRegistryExtension`: settings and tools at load, the copy, standing and fixed prompt section at each `session_start`, and the background refresh with its notices. `session.ts` is the `RegistrySession` the tools read at call time; `tools.ts` defines the four read-only query tools and `repo_registry_bind`; `bind.ts` is the confirm-first bind and clone flow both the tool and `command.ts` (`/repo-registry`: setup, status, refresh, change, set up repos (a placeholder for now), bind) share. The tool set is fixed at load, so a registry connected by the command needs a `/reload`. The logic is in `src/registry`.
- The host lists each factory in `src/host/run.ts` as a built-in (`builtin:branding`, `builtin:welcome`, `builtin:repo-registry`); `-builtin:welcome` switches one off. A name must not collide with pi's own built-ins.

## Rules

- Type-only imports from pi (`import type`). Loading pi at runtime is `src/host`'s job; the boundary test fails otherwise.
- Logic and screens live outside the extension folder: `src/tui-components/` for what is drawn (`create...Component`, `formatTitle`), `src/<concern>/` for anything else. A shell only subscribes to events and hands the screen to pi.
- Draw with `src/tui-components` for identity (banner, brand colours) and pi's theme for everything else. Read the `rad-agent-ux` skill before changing what the user sees.
- Never block startup: pi awaits `session_start` handlers, so do not await an overlay in one, and wrap every read of `ctx` in `try`/`catch`.
- Guard `ctx.ui.notify` and similar calls: after `/new` and `/reload` an old context is stale and throws.
- Per-session state belongs in the factory's closure, not in module scope; pi resets extension UI on reload and `/new`.
- Keep source strings ASCII.

### repo-registry

- The section is fixed per session: built at `session_start` from one index snapshot, chosen once at the first `before_agent_start` (plain, or with the habits under a `customPrompt`), then never changed. A refresh updates the tools' data, not the section.
- The index is rebuilt (`rebuildIndex` in `session.ts`) from the shared copy (`session.shared`) plus the personal entries, at session start, after every applied refresh and after every personal write (`updatePersonal`, which re-reads the file first). A pending promotion the shared copy now has is settled, that is removed from `registry.personal.json`, at session start and after a refresh. `withWriteLock` serializes personal-file writes and clone work: exactly one caller holds it per piece of work, and nothing called from inside it takes it again.
- Two startup notices come from personal entries, both only for a startup with a UI: an error when the personal file cannot be read (its entries are left out, the shared registry still works), and an info line naming the personal entries hidden by a shared name or `github`. The background refresh says the clash notice again when it causes new clashes.
- The tool set is decided at load, from `settings.registry`: connected means five tools, not connected means none. A registry the command connects later needs a `/reload`. Tool text is fixed: no counts, dates or names from the registry.
- The refresh is never awaited by a handler and never throws; it checks `PI_OFFLINE` and the session's `epoch` when it lands, and starts only for a `startup` in tui or rpc mode.
- `notify` is guarded and only called for a startup with a UI, and never after `session_shutdown`.
- Bind confirmation is enforced in code: `repo_registry_bind` does nothing without a UI, and `bind.ts` asks the person before it records or clones. No parameter skips the question.
- Registry text reaches the agent only from `src/registry/`, sanitized. The shell never formats a registry string itself.
- `test/unit/extensions/budget.test.ts` holds the token ceilings (connected 1,400, awareness block 600). A text change that breaks one is shortened, never given a bigger ceiling.

## Pitfalls

- `repo-registry` reads `PI_OFFLINE` inside `session_start`, never at factory time: pi's `main()` sets it after the host built the factories. The refresh is never awaited, never notifies after `session_shutdown`, and its section text is fixed for the session (the prompt cache).
- pi rewrites the terminal title after `session_start` handlers and after slow startup checks, so `branding` re-asserts it on a timer. Clear those timers on `session_shutdown`: a stale one throws inside pi's fatal `uncaughtException` handler.
- With nothing signed in, the welcome is centred over the header's lower rows (versions and hint). That is expected; the header alone shows after one key.
- The welcome keeps no marker. A `<state>/builtin/welcome.json` from an earlier version is ignored and never deleted.
- The banner is static art for the name "Rad Agent". Under another product name both header and welcome fall back to the one-line title.

## Tests

`test/unit/extensions/` with `fake-pi.ts` (a fake pi and fake themes; it has a usable provider by default, so welcome tests pass `model: PI_NO_MODEL, available: []`). `welcome.integration.test.ts` runs real pi with a probe extension, so the no-provider check is proven without a pty. The no-provider and signed-in screens are checked in a real terminal by `test/integration/tui.integration.test.ts` (Linux and macOS only). `repo-registry.integration.test.ts` runs the stub model against `dist/` and, with `RAD_AGENT_TEST_NETWORK=1`, the real registry. That registry is private, so the live test is local only: it is skipped whenever `CI` is set, and otherwise a failed read (including a 404 from the wrong account) fails it. The by-eye checklist is in `docs/maintaining.md`.

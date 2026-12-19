# src/host

The `rad-agent` command: settles pi's environment, state folder and managed settings, routes `update`, then starts pi's CLI in-process with the built-in extensions.

## Owns

- The only runtime import of pi (`pi-runtime.ts`, which prefers pi's bundled entry and falls back to the public one), and the `TextKit` built on pi's drawing package (`PiRuntime.textKit`).
- The environment pi runs in (`environment.ts`): agent folder, update prompts off, inherited pi levers dropped, Node, `tools/` and Git appended to PATH.
- Who handles a command line (`args.ts`): `update` of pi itself is ours, packages and models stay pi's.
- Settings we keep current in pi's `settings.json` (`managed-settings.ts`), Git Bash lookup (`git-bash.ts`), startup notices (`launch-notices.ts`).

## Rules

- Environment, process title and managed settings are settled before pi loads, on every route. pi must never see a personal `~/.pi`.
- Nothing outside this folder knows how pi is started. If another module needs pi, it takes types or arguments from here.
- PATH is appended, never prepended, so a copy the user already has wins.
- Keep the planners pure (`planPiEnvironment`, `routeArgs`, `findGitBash` take their inputs); `run.ts` is the only place that touches the real process.
- Keep a managed setting only while we own it: absent, or still the value we last wrote. Anything else is the user's and is never touched.
- A failed settings write is one stderr line, never a failed launch.

## Pitfalls

- `import "@earendil-works/..."` anywhere else fails `host-boundary.test.ts`, including `createRequire` and dynamic imports.
- `update` forwarding mirrors pi 1.8.0's grammar. When a pi bump changes it, `args.ts` and its tests change with it.
- When `update --all` or `--extensions` hands over to pi afterwards, `run.ts` loads pi before the update runs: a forced reinstall of the running version renames its folder aside.
- An unpackaged run (`node dist/cli.js`) has no `build.json`, so no `tools/` on PATH and pi downloads its own `rg` and `fd`. Use the `rad-agent-dev` skill, which provides them.
- A `bash.exe` on PATH (WSL, WindowsApps) is not Git Bash; `findGitBash` ignores it on purpose.

- `textKit` loads `@earendil-works/pi-tui` on its first call, never at startup. That is a second copy of what pi carries in its bundle, safe only because the kit hands out strings, never components, keys or classes. It is found through pi's dependencies and is not in `package.json`. When pi was loaded by its public entry that copy is pi's own, so `textKit` answers `undefined` (callers draw with `PLAIN_KIT`) rather than change pi's settings for it.

## Tests

`test/unit/{environment,git-bash,launch-notices,managed-settings,host-boundary,pi-runtime}.test.ts`, and `update/args.test.ts` for routing. The integration suite starts a real build with a stub model: `npm run test:integration`.

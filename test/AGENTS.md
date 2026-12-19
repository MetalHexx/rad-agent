# test

Unit, integration and end-to-end suites (vitest, three projects), and the support code they share.

## Owns

- `unit/`: fast, offline, no build needed (`npm test`). `extensions`, `github`, `registry`, `team`, `tui-components`, `update` and `work` mirror their `src/` folders; the rest of the files are flat.
- `integration/`: starts the real app with a stub model (`npm run test:integration`). Runs against `dist/`, or a packaged build when `RAD_AGENT_BUILD_DIR` is set. Sequential, long timeouts.
- `e2e/`: the real one-line installers against a packager output (`RAD_AGENT_RELEASE_DIR=<dir> npm run test:e2e`).
- `support/`: `sandbox.ts` (temp home and state), `rad-agent-process.ts` (spawns the app under test), `pty.ts`, `stub-model-server.ts` (with an optional reply script: text or one scripted tool call), `fake-github.ts` (a local GitHub API for the registry's write endpoints that records every request and its headers; `pull` sets the pull request's branch and how a branch delete answers), `capture-proxy.ts` (proves nothing reaches pi.dev), `synthesize-release.ts`, `release-server.ts`, `github-fetch.ts` (a recording `fetch` and response helpers for the GitHub client tests), `registry-fixtures.ts` (registry documents and git folders written as plain files, no git needed). `registry-source.ts` (a bare-repo registry with pass-or-fail scripts and a fake npm; needs git). `github-world.ts` (an in-memory GitHub as a `FetchLike`, or behind a local server: repos with branches, files, pull requests, reviews and review requests, GraphQL by `operationName`: Team, Instructions and the work items' Board, Item, Closed and Texts, with timestamps from a clock that moves a minute per event, a branch's `work` tree by its tree id, and knobs for what GitHub does for a moment (`filesNotReady`, `mergeNotReady`), truncated blobs, merge methods and forks; it follows GitHub's rules for own approvals, stale blobs and heads and missing approvals, and records every request; a route it does not know answers 500 and lands in `unexpected`).

## Rules

- Run the app only inside `createSandbox()`: a temp home, the state folder redirected, the update check off, `PI_*` and provider credentials removed. Never touch the real `~/.rad` or `~/.pi`.
- Test behaviour, never the wording of the repo's own markdown docs. Nothing asserts on `AGENTS.md`, a skill or `docs/`.
- Take names from `product.json` through `PRODUCT` and `envName()`, not literals, so a rename stays cheap.
- Use a stub model, not a real provider. Network-using tests are gated by `RAD_AGENT_TEST_NETWORK=1`, and the live registry test is also skipped whenever `CI` is set.
- Write tests use the fixture registry (`registry-source.ts`) and the fake GitHub API (`fake-github.ts`), never real GitHub.
- Code that reads `NO_COLOR` or `TERM` stubs them with `vi.stubEnv`, so a developer's shell cannot change the result.
- Unit tests must not need `dist/`. Clean up temp folders in `afterEach`.

## Pitfalls

- Pty tests (`tui.integration.test.ts`) run only where a pty exists: Linux (`script`) and macOS (`python3`). They are skipped on Windows, so a Windows-only green proves nothing about the TUI. Run them on Linux (WSL works).
- Unset `RAD_AGENT_BUILD_DIR` tests `dist/cli.js` after a build; it carries no bundled `rg` or `fd`, so the no-download check runs only with a packaged build.
- The welcome shows only while no model provider is set up, and it covers the header's lower rows, so a no-provider test cannot expect the hint; launch again with a provider (the stub `models.json` and flags) to check the header. In the unit tests, `createFakePi` has a usable provider by default; pass `model: PI_NO_MODEL, available: []` for none (real pi reports a placeholder model, never `undefined`).
- `github-world.ts` mostly answers more than a query selects, which hides a reader that needs a field the query never asked for; where it matters it answers only what GitHub would (the Board's `comments` has `totalCount` and no `nodes`). Keep it honest when you add a reader.
- Wait for a screen's own text with `waitForOutput`, not a fixed delay; the product name alone is not proof, because the terminal title carries it too.

## Tests

Run one file with `npx vitest run test/unit/<file>`. `npm run typecheck` covers the tests too.

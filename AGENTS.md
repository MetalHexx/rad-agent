# Rad Agent

A thin, branded distribution of the pi coding agent: a host command that runs pi in-process with built-in extensions,
plus installers, self-contained builds and release automation. This file routes; detail lives in the module guides and
the skills. Read a module's `AGENTS.md` before editing it.

## Commands

- `npm ci`: install. Never `npm install`.
- `npm run typecheck` and `npm test`: types (src and tests) and unit tests.
- `npm run build`: compile `src/` to `dist/`.
- `npm run test:integration`: runs against `dist/`, or a packaged build with `RAD_AGENT_BUILD_DIR=<dir>`. `npm run test:e2e` tests the installers.
- `npm run package -- --targets host`: a self-contained build in `release/`.
- `npm run render`: regenerate `README.md`, `install.sh` and `install.ps1`. Edit `templates/` and `product.json`, never the generated files. `render:check` fails when they are stale.

## Rules

- **Commits:** Conventional Commits, `type(scope): subject`, imperative, the body says why, one logical change each. Scope is the module (`tui-components`, `host`, `update`, `scripts`, `ci`, `deps`), or the project id when a rad-orc run assigns one (`feat(RAD-AGENT-1): ...`).
- **No agent attribution** in commits or pull request text: no `Co-Authored-By`, no "Generated with".
- Commit, push and open pull requests only when asked; offer instead. Never force-push, never merge, never skip checks or hooks.
- Before a commit: `npm run typecheck` and `npm test`. Add `render:check` when `product.json` or `templates/` changed, `changelog:check` when `CHANGELOG.md` changed, and the integration tests when `src/host`, startup or packaging changed.
- pi is loaded at runtime only by `src/host/pi-runtime.ts`; `src/tui-components`, `src/settings`, `src/github`, `src/registry`, `src/team` and `src/work` import nothing from pi. Tests enforce both.
- The product name, command and state folder come from `product.json`, colours from `brand.json`. Never hard-code them.
- Pins belong to the bump automation: do not hand-edit `package-lock.json`, `build/tools.json` or `build/node.json` outside the flows in `docs/technical/maintaining.md` (and `npm version` in the release skill). pi stays exact-pinned; keep runtime dependencies few.
- GitHub Actions are pinned by commit SHA with the version in a comment. The required check names are load-bearing (`pi-bump.yml` verifies them).
- Works on Windows, macOS and Linux: `node:path`, no shell-only scripts, LF line endings (`.cmd` files are CRLF).
- No telemetry. A new automatic network request needs `docs/technical/privacy.md` updated. No secrets in the repo. Scratch files go in a temp folder.

## Modules

A new module gets an `AGENTS.md` (copy the template in the `rad-agent-guides` skill) and one line here. A change that contradicts a guide updates it in the same commit.

- [src/host](src/host/AGENTS.md): the `rad-agent` command: sets up pi's environment and state, routes `update`, loads pi.
- [src/extensions](src/extensions/AGENTS.md): the built-in pi extensions, one folder each: branding (header, terminal title), welcome, repo-registry (prompt section, query, bind and write tools, shared changes as pull requests, `/repo-registry`), team (`/team`, the command guard) and work (`/work`, the startup notice). The last three have a guide of their own.
- [src/tui-components](src/tui-components/AGENTS.md): drawing helpers that know nothing of pi: brand colours, the banner, the artifact panel and the text kit.
- [src/settings](src/settings/AGENTS.md): the shared, pi-free settings resolver for the built-ins' own folders.
- [src/github](src/github/AGENTS.md): the pi-free GitHub access: REST and GraphQL client, sign-in, process runner, browser opener, and the text and address cleaners they share.
- [src/registry](src/registry/AGENTS.md): the repo registry's pi-free logic: model, recognition, impact, answers, personal entries, entry checks, refresh and bindings, and shared changes: pull requests, the write-only clone and CODEOWNERS.
- [src/team](src/team/AGENTS.md): a team's pi-free logic: its shared repo, the team file and product owners, setting up, the instruction layers, the command guard and its words.
- [src/work](src/work/AGENTS.md): a team's work items, pi-free and read live from GitHub: ids and places, the intent document, state, the board, one item, saving, deciding, search and every sentence.
- [src/update](src/update/AGENTS.md): the launch-time update check and `rad-agent update`.
- [docs](docs/AGENTS.md): the guide for people and the technical docs: who reads each page, how to write it, and where a step's label appears.
- [scripts](scripts/AGENTS.md): packaging, rendering and the pi and tools bump automation (Node `.mjs`).
- [test](test/AGENTS.md): unit, integration and end-to-end suites, and their support code.

Without a guide: `src/product.ts` (reads `product.json`, names the env vars), `src/layout.ts` (build targets and folder layout), `src/version.ts`, `src/cli.ts` (the entry); `assets/` (images the README and the changelog show; add new ones here), `templates/`, `build/` (Node and tool pins), `.github/workflows/`.

## Skills

Use the skills in `.claude/skills/` for contribution and developer workflow.

- `rad-agent-dev`: open the app from this checkout in a fresh environment to try a change by hand.
- `rad-agent-ux`: how the terminal UI is built (header, welcome, colours, where shared UI code lives).
- `rad-agent-extensions`: how to build a built-in extension: folder, shell over pi-free logic, settings, prompt budget and tests.
- `rad-agent-guides`: how to write and keep these `AGENTS.md` files lean. A new skill gets a line here.
- `release`: cut a release: version, the changelog entry the notes are made from, pictures, checks by a person, merge and publish. The one home of the release steps.

# scripts

Node `.mjs` scripts for packaging, generated files and the bump automation, with pure helpers in `lib/`.

## Owns

- `package.mjs`: one self-contained build per target (Node, `app/` with pinned pi, `rg` and `fd` in `tools/`, launchers, `build.json`) plus the archive, `SHA256SUMS` and `release.json`.
- `render.mjs`: `README.md`, `install.sh` and `install.ps1` from `templates/` and `product.json`.
- `pi-bump.mjs`, `pin-tools.mjs`: the daily bump (which also writes its changelog entry) and moving the tools pin.
- `changelog.mjs`, `release-notes.mjs`: check `CHANGELOG.md` and date `[Unreleased]` as a release; render a release's notes from its changelog entry.
- `lib/`: pure helpers (`bump-plan`, `changelog`, `pi-bump-core`, `tools`, `tools-pin`, `tools-bump-core`, `release-files`) and `pinned-download.mjs`, the one place archives are fetched and verified.

## Rules

- Node's own modules only; no dependencies, no shell scripts, no bash-only syntax. These run on Windows, macOS and Linux.
- Entry scripts print a short message and exit non-zero; `lib/` functions throw and never exit.
- Keep helpers pure: network and registry data arrive as parameters so unit tests run offline. Never import `dist/` statically; import it dynamically so tests run on a clean checkout.
- A `lib/*.mjs` that TypeScript tests import gets a `.d.mts` beside it. One that only other scripts import does not.
- Every downloaded archive is checked against its pinned SHA-256 before use. Pins change only through the bump scripts (`docs/technical/maintaining.md`).

## Pitfalls

- Unix targets can be packed only on Linux (GNU tar keeps the executable bits). Windows targets packed off Windows need `zip` and `unzip` on PATH.
- On Windows, unpack zips with `C:\Windows\System32\tar.exe -xf`. Git Bash's `tar` cannot read zips, and PowerShell's `Expand-Archive` left `app/dist` empty in a packaged build.
- A release's notes are its `CHANGELOG.md` entry: `release-notes.mjs` stops when the version has no dated entry, and `release.yml` and CI run `changelog:check` first. Unit tests use fixtures, never the real changelog.
- `render` output is checked in. After editing `templates/` or `product.json`, run `npm run render`; CI runs `render:check`.
- The packager refuses a lockfile with os- or cpu-specific packages, because one shared `app/` tree serves every target.
- `.cache/` holds downloaded archives and is gitignored. Delete it to prove a download path.

## Tests

`test/unit/{bump-plan,changelog,pi-bump,tools,release-files,release-notes,render,pinned-download,dev-launcher}.test.ts`. Packaging itself is proved by building and testing the result: `npm run package -- --targets host`, extract it, then `RAD_AGENT_BUILD_DIR=<dir> npm run test:integration`.

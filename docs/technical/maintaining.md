# Maintaining Rad Agent

## One-time setup

The automation in `.github/workflows/pi-bump.yml` needs the repository configured as follows. `pi-bump.yml` fails with a pointer to this page when the token or the required checks are missing.

1. **Bot token.** Create a secret named `RAD_AGENT_BOT_TOKEN`: a fine-grained personal access token or a GitHub App token scoped to this repository only, with **Contents**, **Pull requests** and **Workflows** read and write. A token is needed because pushes, pull requests and merges made with `GITHUB_TOKEN` do not trigger workflows: CI would not run on a bump PR, and its merge would not trigger `release.yml`.
2. **Auto-merge.** Enable "Allow auto-merge" in the repository settings.
3. **Required checks on `main`.** Add branch protection or a ruleset on `main` requiring exactly these seven checks:
   - `gate / package`
   - `gate / test (linux-x64)`
   - `gate / test (linux-arm64)`
   - `gate / test (darwin-arm64)`
   - `gate / test (darwin-x64)`
   - `gate / test (windows-x64)`
   - `gate / test (windows-arm64)`

   Without them `gh pr merge --auto` could merge immediately, and a failing bump would land on `main`. `pi-bump.yml` refuses to run until it finds all seven.
4. **Tag ruleset.** Add a tag ruleset on `v*` that restricts **updates and deletions** but allows creation, or lists GitHub Actions as a bypass actor. `release.yml` creates tags automatically with `GITHUB_TOKEN`.
5. **2FA.** Require two-factor authentication for maintainers.

## Releasing

The steps of a release (the version, the changelog entry, the checks by a person, the merge and what to do when a release goes wrong) are in the `release` skill: [.claude/skills/release](../../.claude/skills/release/SKILL.md). It is the one home of those instructions. A release's notes are its entry in [CHANGELOG.md](../../CHANGELOG.md).

## How a bump flows

One automation keeps three pins current: pi, and the ripgrep (`rg`) and fd builds that every release bundles (see "Moving the tools pin" below). The bundled tools are what stops pi from downloading them, unpinned and unchecked, on first launch, so they stay close to upstream the same way pi does.

1. **Schedule.** `pi-bump.yml` runs daily. For pi it looks for the highest stable, non-deprecated release newer than the current pin that has been public for at least three days, and applies the same three-day cutoff to every transitive dependency npm re-resolves. For each tool it looks for the highest stable GitHub release newer than the pin, public for at least three days, with an archive for all six targets (a release still uploading its files is passed over). If nothing qualifies, the run ends.
2. **Pull request.** One pull request carries everything that qualified: the exact pi pin and lockfile, the tools' new versions and SHA-256 checksums in `build/tools.json`, and Rad Agent's next patch version with a short entry in `CHANGELOG.md` (the release's notes are made from it; features waiting under `[Unreleased]` are dated into this release), labelled `pi-bump`. When pi moves, the eligible tools move with it, on `bump/pi-<version>`. A tools-only bump is `bump/tools-<tool>-<version>`. Older open bump pull requests are closed as superseded.
3. **Pinning.** Each tool archive is downloaded for every target and hashed, and must match the SHA-256 digest GitHub lists for that asset.
4. **Matrix.** CI runs the full build-and-test matrix on the pull request. The packaged-build tests check that `rg` and `fd` run and report the pinned versions, and that a first launch downloads nothing.
5. **Auto-merge.** When all seven required checks pass, the pull request squash-merges itself.
6. **Auto-tag and release.** The merge changes `package.json` on `main`, so `release.yml` tags `v<version>` and publishes the release.

If CI fails, `pi-bump-failed.yml` adds the `needs-human` label and comments with the run link. The pull request stays unmerged and users stay on the current pins. To resolve it, either push a fix to the bump branch, or close the pull request to decline it. A closed bump is never reopened automatically; the next higher release is picked up as usual.

### Retrying a closed bump

Run `pi-bump.yml` from the Actions tab with `retry_version` set to the pi version (`1.9.0`), or for a tools-only bump to its key (`tools-rg-16.0.1`, or `tools-rg-16.0.1-fd-10.6.0`). Delete the stale bump branch first if it still exists. Closed pull requests stay listed by branch name after the branch is deleted, so deleting the branch alone does not retry the bump.

### Moving the tools pin

`build/tools.json` holds, for `rg` and `fd`, a version and the SHA-256 of each target's archive. The automation rewrites it. To move it by hand, run `node scripts/pin-tools.mjs rg=<version> fd=<version>` (name only the tool you are moving; set `GH_TOKEN` to avoid GitHub's anonymous rate limit). It downloads every target, records the checksums and fails, writing nothing, if a download does not match GitHub's digest or a target has no archive. Then run the full test matrix.

Linux builds use the static musl archives so they run on any distribution. Each build puts the binaries in `tools/` and their licence files in `tools/licenses/`, and the host appends `tools/` to PATH after the existing entries, so a copy the user already has on PATH wins. A run from an unpackaged checkout has no `tools/` folder, so pi downloads its own as it always did.

## Moving the Node pin

The Node version bundled into releases is pinned in `build/node.json`, with the SHA-256 of each archive. Move it by hand: set `version`, replace every checksum with the one published in `SHASUMS256.txt` for that Node release, then run the full test matrix.

## Renaming the product

`product.json` is the one definition. Run `npm run render` after changing it to regenerate the README and both installers. The GitHub workflows are not generated: also update the archive names in the `build-and-test.yml` matrix, the launcher name in the upgrade step of `release.yml`, and the default command in `scripts/release-notes.mjs`. The state folder needs its one-time migration as well. The banner, which the header and the welcome both draw, is static art for the name "Rad Agent" (`src/tui-components/banner.ts`). After a rename both fall back to a one-line title on their own, until you regenerate the banner (the file header says how) and update `BANNER_FOR`.

## Terminal title

The terminal title is `Rad Agent - <folder>`, or `Rad Agent - <session name> - <folder>` for a named session. This follows pi's own `<name> - <folder>` convention, so several open terminals stay distinguishable. It is a deliberate reading of "set the terminal title to Rad Agent". To make the title exactly the product name, change `formatTitle` in `src/tui-components/title.ts`.

## Brand colours

The brand colours live in `brand.json` at the repo root: `primary` (orc green), `accent` (neon magenta), `highlight` (cyan), `secondary` (violet), `background` (deep indigo) and `panel` (navy), taken from the Rad Orc logo, plus `text` (near-white), which is the body text colour on a panel so it stays readable on a light terminal theme. `src/tui-components/brand.ts` loads them and offers `createPainter(mode)` (and `createPainterForTheme(theme)`, which picks the mode from pi's theme), which paints text, backgrounds and gradients by role. `src/tui-components/banner.ts` draws the banner with the painter.

UI code never writes a hex value. It asks the painter for a role, so changing a colour is a one-line edit to `brand.json`, and a user-changeable theme can later merge an override over these defaults. The painter uses 24-bit colour when pi's theme says the terminal supports it, falls back to the nearest of 256 colours, and draws no colour at all when `NO_COLOR` is set. Nothing may be carried by colour alone.

The header's banner (a gradient from `accent` at the top to `highlight` at the bottom), the welcome and the intent panel use brand colours. The panel's grey is `text` mixed toward `panel`, so it is no colour of its own in `brand.json`. The notices of `/team` and `/work` are `highlight` on a dark theme and `secondary` on a light one, where cyan fades. Everything else uses pi's active theme colours: the header's grey versions line (`v0.1.0  (pi 1.8.0)`, without the name, which the art already spells), and the title bar. The header has no panel, so its text follows the user's terminal theme.

How the UI is meant to be built, and where shared UI code lives (`src/tui-components/`, which never imports pi), is in the repo skill `.claude/skills/rad-agent-ux/SKILL.md`. To try a change by hand in a fresh environment, use `.claude/skills/rad-agent-dev/` (`node .claude/skills/rad-agent-dev/scripts/dev.mjs run pristine`). The repo map for agents is `AGENTS.md`, and `.claude/skills/rad-agent-guides/` says how to keep it lean.

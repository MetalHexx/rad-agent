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

## Before the first release: check the terminal experience by eye

Repeat this whenever the built-in extension changes. Check that the header, the title (including after `/new` and `/reload`), the welcome and the update notice read correctly in:

- macOS Terminal
- a common Linux terminal (GNOME Terminal or Konsole)
- Windows Terminal
- the classic Windows PowerShell console
- a high-contrast theme
- a monochrome session (`NO_COLOR=1` or `TERM=dumb`; the welcome honours both, pi's own colours do not)
- a light terminal theme, where the welcome's dark panel must still be readable

Also confirm that one key dismisses the welcome, that no meaning depends on colour, and that a terminal under about 27 rows or 72 columns shows the one-line title instead of the banner without clipping anything.

## How a release happens

A release is created by either of two triggers, both handled by `release.yml`:

- **Push a `v<version>` tag.** The tag must match `version` in `package.json`.
- **Merge a version bump to `main`.** A push to `main` that changes `package.json` creates the `v<version>` tag if it does not exist yet, then continues as for a pushed tag.

Either way the full matrix runs on the tagged commit, the updater is exercised from the previously published release, and only then is the GitHub release created. You can also run the workflow by hand with `workflow_dispatch`.

### The first live run of the upgrade check

The first release has no earlier release, so `upgrade-from-published` is skipped and the release publishes without it. The check first runs for real on the **second** release, after that release's tag already exists, so a fault in it would hold the release back at the last step.

- **Rehearse before the second release.** Download the first release's assets into a folder and run the installer end-to-end suite against it: `RAD_AGENT_RELEASE_DIR=<folder> npm run test:e2e`. It exercises the same install-then-update path as the job, with the assets you give it.
- **If it fails on the day and the build is fine,** fix the workflow on `main` and run `release.yml` by hand (`workflow_dispatch`). A tag that was never released is picked up again, not recreated.
- **To release past a broken check,** run `release.yml` by hand from a branch where that job's `if:` is `false`. The `publish` job accepts a skipped upgrade check. Use this only when the check, not the build, is at fault, and put the fix on `main` straight afterwards.

## How a pi bump flows

1. **Schedule.** `pi-bump.yml` runs daily and looks for the highest stable, non-deprecated pi release newer than the current pin that has been public for at least three days. The same three-day cutoff is applied to every transitive dependency npm re-resolves. If there is none, the run ends.
2. **Pull request.** It opens `bump/pi-<version>` with the exact pin, the lockfile and Rad Agent's next patch version, labelled `pi-bump`. Older open bump pull requests are closed as superseded.
3. **Matrix.** CI runs the full build-and-test matrix on the pull request.
4. **Auto-merge.** When all seven required checks pass, the pull request squash-merges itself.
5. **Auto-tag and release.** The merge changes `package.json` on `main`, so `release.yml` tags `v<version>` and publishes the release.

If CI fails, `pi-bump-failed.yml` adds the `needs-human` label and comments with the run link. The pull request stays unmerged and users stay on the current pin. To resolve it, either push a fix to the `bump/pi-<version>` branch, or close the pull request to decline that version. A closed bump is never reopened automatically; the next higher release is picked up as usual.

### Retrying a closed bump

Run `pi-bump.yml` from the Actions tab with `retry_version=<version>`. Delete the stale `bump/pi-<version>` branch first if it still exists. Closed pull requests stay listed by branch name after the branch is deleted, so deleting the branch alone does not retry the bump.

## Rolling back a bad release

Users can go back with `rad-agent update <previous-version>`. Maintainers can publish a fixed patch release, or move the "latest" marker back to the previous release with `gh release edit <previous-tag> --latest`.

## Moving the Node pin

The Node version bundled into releases is pinned in `build/node.json`, with the SHA-256 of each archive. Move it by hand: set `version`, replace every checksum with the one published in `SHASUMS256.txt` for that Node release, then run the full test matrix.

## Renaming the product

`product.json` is the one definition. Run `npm run render` after changing it to regenerate the README and both installers. The GitHub workflows are not generated: also update the archive names in the `build-and-test.yml` matrix, the launcher name in the upgrade step of `release.yml`, and the default command in `scripts/release-notes.mjs`. The state folder needs its one-time migration as well. The welcome's banner is static art for the name "Rad Agent" (`src/extension/banner.ts`). After a rename it falls back to a one-line title on its own, until you regenerate the banner (the file header says how) and update `BANNER_FOR`.

## Terminal title

The terminal title is `Rad Agent - <folder>`, or `Rad Agent - <session name> - <folder>` for a named session. This follows pi's own `<name> - <folder>` convention, so several open terminals stay distinguishable. It is a deliberate reading of "set the terminal title to Rad Agent". To make the title exactly the product name, change `formatTitle` in `src/extension/title.ts`.

## Brand colours

The brand colours live in `brand.json` at the repo root: `primary` (orc green), `accent` (neon magenta), `highlight` (cyan), `secondary` (violet), `background` (deep indigo) and `panel` (navy), taken from the Rad Orc logo, plus `text` (near-white), which is the body text colour on a panel so it stays readable on a light terminal theme. `src/brand.ts` loads them and offers `createPainter(mode)`, which paints text, backgrounds and gradients by role.

UI code never writes a hex value. It asks the painter for a role, so changing a colour is a one-line edit to `brand.json`, and a user-changeable theme can later merge an override over these defaults. The painter uses 24-bit colour when pi's theme says the terminal supports it, falls back to the nearest of 256 colours, and draws no colour at all when `NO_COLOR` is set. Nothing may be carried by colour alone.

The header and the title bar use pi's active theme colours. The first-launch welcome is the one place that uses brand colours today.

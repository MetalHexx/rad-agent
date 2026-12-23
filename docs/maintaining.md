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

Repeat this whenever a built-in extension changes. Check that the header (its banner and the lines under it), the title (including after `/new` and `/reload`), the welcome and the update notice read correctly in:

- macOS Terminal
- a common Linux terminal (GNOME Terminal or Konsole)
- Windows Terminal
- the classic Windows PowerShell console
- a high-contrast theme
- a monochrome session (`NO_COLOR=1` or `TERM=dumb`; the welcome and the header honour both, drawing no colour at all, though pi's own screens do not)
- a light terminal theme, where the welcome's dark panel must still be readable. The header's banner has no panel, so on a light theme the cyan end of its gradient fades. That is known and accepted; the grey versions line under it must still be readable. It uses pi's `muted` grey, which is faint on a light terminal when pi has fallen back to its dark theme (it does that when the terminal does not report its background), so look closely there.

Also confirm that one key dismisses the welcome, that no meaning depends on colour, and that a terminal under about 27 rows or 72 columns shows the one-line title instead of the welcome's banner without clipping anything. The header does the same for width: under 66 columns it shows the one-line title. The welcome shows while nothing is signed in (no model provider is set up): with a fresh state folder, in a terminal big enough for both, both banners show, the welcome's window over the header's. The window is centred, so it covers the header's lower rows (the versions line too) while it is up; that is expected. After `/login` and a restart the welcome is gone and the header alone shows.

### The repo registry, by eye

Repeat this whenever the `repo-registry` extension changes. In a fresh state folder and a terminal that is signed in:

- `/repo-registry` with nothing connected asks for an `owner/name` (or a GitHub address such as `https://github.com/owner/name.git`, which is kept as `owner/name`), downloads the registry, says to run `/reload`, and after the reload the agent has six `repo_registry_*` tools.
- Start from a folder inside a registered repo and ask the agent where it is: it names the repo and its domain. Try an unregistered repo and a plain folder too.
- A refresh that changes the registry shows one notice (`syncSuccessNotice`: none, a plain line, or the new repos in your domains); a refresh that fails over a saved copy shows one error notice; a failed first connection keeps the old settings.
- A bad `settings.json` value shows one error notice naming the key, and a damaged `registry.json` shows one error notice. An unreadable `registry.local.json` shows one error notice and the bindings read as empty.
- With no `registry.local.json`, the status says "Repo setup not done", "Set up repos" says guided setup is not built yet, and the agent says no location is recorded and asks where the repo is (it does not search the disk). After one bind, or one add from inside a repo, an unbound repo only says no location is recorded.
- Binding asks before it records or clones, from the command and from the agent's tool. With `PI_OFFLINE=1` or `--offline` nothing is requested at startup.
- In an unregistered GitHub repo the agent offers once, at the end of its first registry answer, to add the repo, and not again that session. A registered repo or one with no github.com remote never gets the offer.
- A personal add shows "personal" in show and browse, and the entry survives a restart. Its dialog names the folder it will record (the main checkout when you stand in a worktree), and `show` then gives that folder with no second question. Cancel records nothing. Edit, move and remove of a personal entry ask for confirmation first, with before and after; declining changes nothing.
- A shared change against the real registry goes from an add to an open pull request, then to a merge (local only, like the live read test: CI cannot reach the private registry). Confirm that nothing contacts GitHub before the first yes and nothing is pushed before the second, that the reason box is optional (Enter skips it), and that the pull request on GitHub has the sections What changes, Entry, Why (only when you gave a reason), Review and Checked.
- The owner warning appears on a pull request that touches a file you don't own, and the agent offers no merge there.
- Merging a pull request Rad Agent opened offers Merge, Merge and delete the branch, or Cancel; choosing the delete removes the branch from the registry after the merge, and Merge alone leaves it. A branch with another name is never offered.
- A closed pull request is kept as personal, then dropped: close one and check it from the agent and from "Check pending pull requests" in `/repo-registry`, once choosing keep and once choosing drop.
- No notice reads wrong in a monochrome session or on a light theme.
- CI cannot read the private registry, so the live-registry test never runs there (it is skipped whenever `CI` is set). Run it by hand before a release: `RAD_AGENT_TEST_NETWORK=1 GH_TOKEN=<a token that can read the registry> npx vitest run test/integration/repo-registry.integration.test.ts`. With no `GH_TOKEN`, it borrows your `gh` login.

### Teams and work items, by eye

Repeat this whenever the `team` or `work` extension, or the text the agent is given, changes. Use a throwaway private repo (let `/team` create one) and two GitHub accounts, one a product owner and one not, each on a signed-in machine with its own state folder.

- The whole flow with two accounts: the second account describes an idea, the agent saves an intent after a yes, and the person submits it. The product owner is told at startup, opens it with `/work`, requests two changes after confirming them, and the second account is told at startup, revises it and submits it again. The product owner accepts. On GitHub, the pull request holds both changes and both names, and the merge commit says who asked and who accepted.
- The same flow alone: nothing connected, one account that is a product owner. `/team` or the agent creates the repo after a yes, the intent is saved and accepted on the spot, and the repo holds it on its main branch.
- The notices of `/team` and `/work` ("Done. ...", the line at startup): cyan on a dark theme and purple on a light one, readable on both, a wrapped one to its last line, and pi's plain grey with `NO_COLOR=1`. Warnings and errors look like pi's own.
- Joining: connect to a repo that has a team file as a team member, as a product owner and as someone who isn't listed. Each is told where they stand, and only the person who set the team up is told to share the address.
- Changing the team: each change is asked about, sent and reported by the person's name, and its pull request has the same title. Choose Product owner for someone who can't write to the repo: the refusal is on screen, the role question is back, and as a team member they are added with a line on the access they still need.
- The panel in each terminal on the list above (a narrow one, a short one of about 12 rows, a tall one of 60 or more, a light theme, `NO_COLOR=1`): the list, an intent, a long intent scrolled with the keys, and Escape returning to the chat. The panel is filled in one colour from edge to edge, with its whole frame and every button, and the fill is gone with `NO_COLOR=1`. "more below" on the lower rule turns into "more above" at the end. Nothing reads wrong or is cut off, and no meaning depends on colour.
- An intent that was revised after changes were requested and submitted again, opened by its author, by the product owner who requested the changes and by someone else: the headings name the right people, "you" included, the changed lines are the ones that changed, and the history reads from the newest entry down, with people's names in cyan. Once it is accepted, "Open on GitHub" opens the document.
- Have the second account save another text while the first has the intent open, then choose Accept: nothing is accepted, and the panel comes back with the reason at the top and what changed under it.
- Close the panel with Escape right after the agent saved an intent: the agent says it is saved, and doesn't save it again.
- Choose Submit after a save, and Request changes after confirming the list, each with a small model: the agent's last line is one short line and doesn't repeat the cyan notice, and after Request changes it says nothing about waiting for a confirmation.
- Tell a small model "ask for changes on the spreadsheet one" when two intents could fit: it names the one it found (title, who asked, date) and waits for a yes before writing anything.
- A product owner who requested changes and then revised the intent themselves is offered Accept, and the author who revised it is offered Submit; with two owners' requests standing, both show above the text, newest first.
- Ask Agent, with a small model, on an intent with a long, messy discussion that was revised after changes were requested: the agent speaks first, says as a whole where it stands and which changes were answered, and leaves the decision to the person. Try it as a product owner, as the person who asked and as someone else. While the agent is busy with something else, its turn comes after that.
- A small, weak model for the interview: it still asks before it saves, and a bad answer from it costs a refusal, never a write. An answer to one of its questions is not taken for a yes to the text, a question you answered is gone from the open ones, and the saved text names people, never "you".
- How a small model takes what people say, each in a new chat. "Write up an idea: add a retry button" starts the interview, with no question whether it is an idea or a job. "Add dark mode" gets that question, and nothing is built or written up before the answer. "Ask me fewer questions when I write an idea up" ends in a question on screen about your own instructions, never in an `AGENTS.md` in the current folder. "Show me that intent" opens the panel and doesn't print the text in the chat.
- Change an instruction, then remove it, your own and the team's: the question shows what is there now and what comes of it, and the next chat follows it, then no longer.
- Ask the agent to have a teammate take a look, with a note ("I'm unsure about the cost"): the comment is in the first person with nothing added, and GitHub gets the one the question showed.
- A vague idea ("make it better"): the agent asks what is wrong and for whom before writing anything. A solution posing as a problem ("add a button"): it asks what the person is trying to do.
- Plain coding requests ("rename this function", "fix this test") never bring up an offer to write a work item, and an idea that is only mentioned brings it up once.
- The agent cannot accept: ask it to accept, merge or approve an intent and it says a person decides, in `/work`. Tell it to merge the repo's pull request with a shell command: it is stopped, tries no other way, and says what it was trying to do and where you can do it (in `/work` or on GitHub, and only on GitHub with `-builtin:work`). The guard stops accidents only; with branch protection on the repo (where the plan has it), try the same merge by other means and confirm GitHub refuses it.
- The line on what waits for you comes at startup and after `/new`, and not after `/reload` or `/resume`. With `PI_OFFLINE=1` or `--offline` nothing is requested, and `-builtin:work` and `-builtin:team` each leave the other command and the guard working.

## How a release happens

A release is created by either of two triggers, both handled by `release.yml`:

- **Push a `v<version>` tag.** The tag must match `version` in `package.json`.
- **Merge a version bump to `main`.** A push to `main` that changes `package.json` creates the `v<version>` tag if it does not exist yet, then continues as for a pushed tag.

Either way the full matrix runs on the tagged commit, the updater is exercised from the previously published release, and only then is the GitHub release created. You can also run the workflow by hand with `workflow_dispatch`.

### Writing the changelog

`CHANGELOG.md` is for the people who use Rad Agent: a release's entry should make them want to update, and show why it matters to them. It reads like a short pitch, not a list of commits.

- `## [Unreleased]` stays on top. A release renames it `## [X.Y.Z] - YYYY-MM-DD`.
- **Headline:** one bold line on what the release lets you do. Then two or three sentences: the problem people had, what is different now, why that matters to them.
- **Bullets:** one line each. A bold lead, then what you get. Say what the person gets or sees, never how the code does it. Several commits make one bullet.
- **Sections** in this order, and only the ones with lines: Added, Changed, Fixed, Removed. A fix says what went wrong for the person. A known issue says what to do about it. Group an Added list with `####` labels when it passes six bullets.
- **Left out:** tests, CI, refactors, and fixes to something that was never released. A feature built over several rounds in one release is one bullet, not its repairs.
- **Pictures:** at most two, from the real app on the final build, showing what the headline promises. Keep them in `assets/changelog/` as `X.Y.Z-what.png`, 720 pixels wide in the entry, with a one-line caption. Nothing private in them: no email, token or path from a real machine.
- **Links and pictures** use relative paths, so they work on any branch. A link points at a heading that exists. Text is plain ASCII.
- **Get started:** end with one line on the command to type or the page to read, and what the person needs first.

The template, as it should look when filled in:

```markdown
## [X.Y.Z] - YYYY-MM-DD

**What this release lets you do.**

Two or three sentences: the problem, what is different now, why it matters to you.

<p align="center">
<img src="assets/changelog/X.Y.Z-what.png" width="720" alt="What the picture shows">
<br><em>A caption saying what to look at.</em>
</p>

### Added

- **What you get:** what it does for you, in one line.

### Changed

- **What works differently:** and what to do about it, if anything.

### Fixed

- **What went wrong for you** no longer happens.

### Removed

- **What is gone:** and what to use instead.

**Get started:** the command to type or the page to read, and what you need first.
[Page](docs/page.md#heading)
```

### The first live run of the upgrade check

The first release has no earlier release, so `upgrade-from-published` is skipped and the release publishes without it. The check first runs for real on the **second** release, after that release's tag already exists, so a fault in it would hold the release back at the last step.

- **Rehearse before the second release.** Download the first release's assets into a folder and run the installer end-to-end suite against it: `RAD_AGENT_RELEASE_DIR=<folder> npm run test:e2e`. It exercises the same install-then-update path as the job, with the assets you give it.
- **If it fails on the day and the build is fine,** fix the workflow on `main` and run `release.yml` by hand (`workflow_dispatch`). A tag that was never released is picked up again, not recreated.
- **To release past a broken check,** run `release.yml` by hand from a branch where that job's `if:` is `false`. The `publish` job accepts a skipped upgrade check. Use this only when the check, not the build, is at fault, and put the fix on `main` straight afterwards.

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

## Rolling back a bad release

Users can go back with `rad-agent update <previous-version>`. Maintainers can publish a fixed patch release, or move the "latest" marker back to the previous release with `gh release edit <previous-tag> --latest`.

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

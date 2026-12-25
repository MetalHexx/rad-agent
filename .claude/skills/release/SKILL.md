---
name: release
description: Cut a Rad Agent release, from a branch to a published GitHub release. Interviews the user about the version and the headline, drafts the changelog entry the release notes are made from, offers to take screenshots and walks them through it, bumps the version, runs the checks and the checks by a person, opens the pull request, and sees the merge and the publish through. Use when the user wants to release, ship, publish or tag a version, write the changelog or release notes, bump the version, fix a release, or rewrite a published release's notes.
---

# Releasing Rad Agent

The one home of the release steps. `docs/technical/maintaining.md` keeps the one-time repository setup, the bump automation and the pins; `AGENTS.md` keeps the repo's rules.

| Need | Reference |
|---|---|
| Writing the changelog entry: the rules, the template, the bump's entry | [references/changelog.md](references/changelog.md) |
| Offering pictures and taking them with the user | [references/screenshots.md](references/screenshots.md) |
| The checks by a person: terminals, the repo registry, teams and work items | [references/by-eye-checks.md](references/by-eye-checks.md) |
| How a release publishes, a half-done or bad release, refreshing old notes | [references/publishing.md](references/publishing.md) |

**Always:**

- **Merging into `main` publishes.** Never mark the pull request ready, merge or push to `main` without the user's explicit go for this release. The user squash-merges.
- A release's notes are its `CHANGELOG.md` entry. The workflow stops before tagging when the version has no dated entry.
- Talk in short steps, and lead with what the user must do or decide. In a walk-through, one action per message.
- Draft; never ask the user to write from a blank page. Read the code and docs of a feature before you describe it, not only its commit subject.
- **No agent attribution** in commits, the pull request, the notes or the squash message. Before the pull request is ready, run `git log --format='%an %ae %cn %ce%n%B' origin/main..HEAD` and read the pull request body for `Co-Authored-By`, `Generated with`, `claude`, `anthropic`. Read each hit: `.claude/` paths match.
- Never edit a published release, or move or delete a tag, without the user's yes for that edit.

## 1. Read the branch

```sh
git fetch origin
git branch --show-current; gh pr list --head "$(git branch --show-current)" --state open
git log origin/main..HEAD --no-merges --format='%h %s%n%b'      # everything to be released
git log origin/main..HEAD --no-merges --format='%h %s' -- '*.md'
git describe --tags --abbrev=0 --match 'v*' origin/main           # the last release
```

- **Where you are.** On `main`? Branch first. A pull request already open from this branch is the release pull request: update it, never open a second.
- **Behind `main`?** The daily bump may have released meanwhile, which moves `package.json`, the lockfile and `CHANGELOG.md`. Merge `origin/main` into the branch before anything else and settle any conflict with the user. Never rebase a pushed branch.
- **Prepared before?** A version ahead of the last release with a dated entry means the release was prepared earlier: skip the version question and the bump, check the entry rather than rewrite it.
- Sort the commits by what a person would notice. `test`, `ci`, `chore` and `refactor` stay out of the notes, and so do fixes to something that never shipped.
- **Docs check.** A `feat` or `fix` commit with no doc change of its own or after it: list those commits and offer to bring the docs up to date first. A change that contradicts a guide updates the guide.

## 2. Interview

One round, at most four questions, each with your suggestion first. Use the `AskUserQuestion` tool if you have it. Never ask what the commits or the code already answer.

1. **The version.** Features: minor. Only fixes: patch. A change that breaks a working setup: minor while the version is `0.x`, otherwise major. Give the version you would pick and why, in a line.
2. **The headline.** Draft it first, from the commits, the pull request and the code: the one bold line and the two or three sentences on why this release matters. Ask whether it says what they want people to take from it, or the angle should change.
3. **What leads, what stays out.** Name the two or three things you would lead with, and anything half-finished or private you would leave out.
4. **Pictures.** Offer to take screenshots of the change and walk them through it ([references/screenshots.md](references/screenshots.md)).

## 3. Draft the entry

Write it under `## [Unreleased]`, following [references/changelog.md](references/changelog.md). Show it and wait for the user's OK or edits; they review it on GitHub too. Run `npm run changelog:check`.

## 4. Pictures

If they said yes: [references/screenshots.md](references/screenshots.md). Add each picture to the entry, then run the check again.

## 5. Bump

```sh
npm version <X.Y.Z> --no-git-tag-version   # package.json and package-lock.json
node scripts/changelog.mjs promote <X.Y.Z> # dates [Unreleased] as X.Y.Z, today
npm run changelog:check
```

Then the preview, in a scratch folder and not in the repo. It is exactly what the release will say; links point at the branch until the tag exists:

```sh
node scripts/release-notes.mjs --version <X.Y.Z> --pi "$(node -p "require('./package.json').dependencies['@earendil-works/pi-coding-agent']")" --previous <last release tag, or none> --repo "$(gh repo view --json nameWithOwner -q .nameWithOwner)" --ref "$(git branch --show-current)" > <scratch>/notes.md
```

Read it in full, and show the user the parts that are not their entry (pi pin, install, roll back).

## 6. Checks

`npm run typecheck`, `npm test`, `npm run build`, `npm run render:check`, `npm run changelog:check`. When `src/host`, startup or packaging changed: `npm run package -- --targets host`, then `RAD_AGENT_BUILD_DIR=<dir> npm run test:integration`. CI runs the rest on six platforms.

Then the checks by a person, from [references/by-eye-checks.md](references/by-eye-checks.md): only the lists the release touched, one machine at a time. Say plainly which terminals and systems could not be covered. A failure goes back to a fix on the branch, then this step again.

## 7. The pull request

Commit `chore(<scope>): release X.Y.Z` with the bump and the dated entry, using the scope the branch already uses. Push. Open or update the pull request as a **draft**, titled in Conventional Commits form. Its description says what ships (the headline), carries the notes preview, and says what was and was not checked.

## 8. Merge day

- All seven required checks are green on the head. The attribution scan (Always) is clean.
- The entry's date is today's. If not, edit the date in the heading and run `npm run changelog:check`.
- `main` has not moved `package.json` meanwhile (`git fetch`, then `git diff HEAD...origin/main -- package.json`).
- Ask for the go, saying the scan is clean. On it, mark the pull request ready. The user squash-merges.

## 9. After the merge

`gh run list --workflow release.yml --limit 1`, then `gh run watch <id>`. When it finishes:

- The release's notes match the preview: `gh release view v<X.Y.Z> --json body -q .body`. Its pictures load.
- The assets and `SHA256SUMS` are there, and `upgrade-from-published` passed (the old release updated to this one).
- Half done or broken: [references/publishing.md](references/publishing.md). A broken release is fixed by a patch release, never by moving a tag.

**A hotfix** is the same steps with a patch version: branch from `main`, fix, one `### Fixed` bullet that says what went wrong for the person.

**The daily bump** releases a patch on its own, with its own short entry, and dates anything waiting under `[Unreleased]` into that release. Release feature work in one pull request, as above, so it never waits for a bump to publish it.

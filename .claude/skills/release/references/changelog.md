# Writing the changelog entry

`CHANGELOG.md` is for the people who use Rad Agent. A release's entry should make them want to update and show why it matters to them. It reads like a short pitch, not a list of commits. The GitHub release's notes are this entry, word for word, with the install and roll back sections below it.

## The rules

- `## [Unreleased]` stays on top, empty. Write the entry there; `node scripts/changelog.mjs promote X.Y.Z` renames it `## [X.Y.Z] - YYYY-MM-DD` and leaves a fresh one.
- **Headline:** one bold line on what the release lets you do. Then two or three sentences: the problem people had, what is different now, why that matters to them. One theme for the whole release.
- **Bullets:** one line each, about 110 characters at most. A bold lead, then what you get. Say what the person gets or sees, never how the code does it. Several commits make one bullet.
- **Sections** in this order, and only the ones with lines: Added, Changed, Fixed, Removed. A fix says what went wrong for the person. A known issue says what to do about it. Group an Added list with `####` labels when it passes six bullets.
- **Left out:** tests, CI, refactors, and fixes to something that never shipped. A feature built over several rounds inside one release is one bullet, not its repairs.
- **True to the code.** Read what the feature does before you claim it ("in a registered repo", not "in any repo"). Name a command, a setting or a page only if it exists.
- **Pictures:** at most two, from the real app on the final build, showing what the headline promises ([screenshots.md](screenshots.md)). 720 pixels wide in the entry, a one-line caption.
- **Links and pictures** use relative paths, so they work on any branch; the notes script pins them to the release's tag. A link points at a heading that exists. Text is plain ASCII.
- **Get started:** end with one line on the command to type or the page to read, and what the person needs first.

## The template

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

Keep Fixed and Removed in the template even when a release has none; leave them out of the published entry.

## What is checked, and what is not

`npm run changelog:check` (also run by CI and by `release.yml` before it tags) checks the shape: the title, `[Unreleased]` first, dated entries that go down, the four section names in order, plain ASCII, every relative link and picture pointing at a file and heading that exist, and that the package's version has a dated entry with bullets. How well an entry reads is on you: the rules above.

## The bump's entry

The daily bump writes its own entry in its pull request, under `### Changed`: "**Built on pi X:** ..." and "**Bundled tools updated:** ...". If features are waiting under `[Unreleased]`, it dates them into its release and adds those bullets to them. So that nothing publishes under a version nobody chose, release feature work in your own pull request.

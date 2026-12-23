# How a release publishes, and when it does not

`release.yml` publishes. A release starts one of two ways:

- **A version bump merged to `main`.** A push to `main` that changes `package.json` creates the `v<version>` tag if it does not exist yet, then continues as for a pushed tag. This is the normal way: the release pull request and the daily bump both end here.
- **A pushed `v<version>` tag.** The tag must match `version` in `package.json`.

You can also run the workflow by hand from the Actions tab (`workflow_dispatch`).

## What it does, in order

1. **`prepare`:** checks that `CHANGELOG.md` has a dated entry with bullets for the version (so a release with no notes stops in seconds), creates the tag, and finds the previous release.
2. **`gate`:** the full build-and-test matrix on the tagged commit (the seven required checks).
3. **`upgrade-from-published`:** installs the previous published release and updates it to the new build with the published updater. Skipped when there is no previous release.
4. **`publish`:** renders the notes from the changelog entry (`scripts/release-notes.mjs`, pictures and links pinned to the tag) and creates the GitHub release with the archives and `SHA256SUMS`.

## When it goes wrong

- **A step failed and the build is fine** (a flaky runner, a fault in the workflow): fix the workflow on `main` if needed, then run `release.yml` by hand. A tag that was never released is picked up again, not recreated.
- **The upgrade check is at fault, not the build:** run `release.yml` by hand from a branch where that job's `if:` is `false`. The `publish` job accepts a skipped check. Put the fix on `main` straight afterwards. Ask the user first.
- **The release is bad:** users can go back with `rad-agent update <previous-version>`. To make the previous release the "latest" again: `gh release edit <previous-tag> --latest`. Then fix forward with a patch release. Never move or delete a published tag.
- **No dated entry:** `prepare` failed with the fix in its message. Write the entry, run `node scripts/changelog.mjs promote <version>`, merge, and run the workflow by hand.

## Rewriting a published release's notes

Only on the user's yes, for one release at a time, after they have read the full text. The notes are `renderNotes` over the entry, so the command that makes them is the one the workflow runs, with `--ref` set to the release's tag:

```sh
git show <tag>:package.json                       # the pi pin at that release (dependencies)
node scripts/release-notes.mjs --version <X.Y.Z> --pi <pi> --previous <the release before it, or none> --repo <owner/name> --ref <tag> > <scratch>/notes.md
git cat-file -e <tag>:<path>                      # each file the entry links to must exist at the tag
gh release edit <tag> --notes-file <scratch>/notes.md
```

The text comes from the `CHANGELOG.md` in your checkout, not the tag's. A link to a file that did not exist yet at the tag would break: pin that release to a later ref (`--ref main`), or fix the link. Read the result in full, show it, and check the release page afterwards. The release's title, assets and tag are untouched.

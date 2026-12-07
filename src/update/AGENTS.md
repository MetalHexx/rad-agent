# src/update

The launch-time "newer release" notice and `rad-agent update [version]`, which swaps the installed build for another release.

## Owns

- `check.ts` and `notice.ts`: the daily check, its cache in `<state>/host/update-check.json`, and the one-line notice.
- `command.ts`, `apply.ts`, `download.ts`, `release-source.ts`: the update command, the atomic switch, checksum-verified downloads, and release manifests.
- `version.ts`: semver parsing and comparison.

## Rules

- The launch check never delays startup or blocks input, never throws, and stays silent offline. Nothing in its handler is awaited.
- A cached answer under about 20 hours old is used as is. A connection failure is not recorded, so the next launch retries; a server error is recorded, so a broken release is not asked about every launch.
- Downloads are checked against the published SHA-256 before anything is installed. A mismatch deletes the file.
- Switching builds is one rename of the `current` pointer. Any failure before it leaves the install as it was, and `~/.rad` state is never touched.
- Versions become folder names, so they must match `SAFE_VERSION`.
- `undici` is imported only in `download.ts`, on the update command's path (about 190 ms to load).

## Pitfalls

- A forced reinstall of the running version renames its folder aside, so when pi runs after the update (`update --all`), `src/host/run.ts` loads pi first.
- An unpackaged run has no `build.json`, so it neither checks nor can self-update. Test with a packaged build or the `RAD_AGENT_RELEASE_BASE_URL` seam.
- Extract archives with the system `tar` on Unix and Windows' own `System32\tar.exe`, never one found on PATH (Git Bash's cannot read zip).
- An install lock older than 15 minutes is a crashed update's and is taken over; a fresh one fails the command with `LockHeldError`.
- The ctx given to a notice handler throws after `/new` or `/reload`; keep the guards around `notify`.

## Tests

`test/unit/update/`, with fake servers and folders. `test/integration/update.integration.test.ts` and `test/e2e/` run the real update and installers against a synthesized release (`test/support/synthesize-release.ts`).

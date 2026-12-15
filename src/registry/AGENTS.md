# src/registry

The repo registry's pi-free logic: the validated read model, recognition of where the agent stands, the impact rule, and every string the agent is shown. The sync half (settings, store, credentials, GitHub fetch, refresh, notices) and the bindings writer and cloner (`bind.ts`) live here too. The pi shell that uses all of it is `src/extensions/repo-registry`; the person-facing settings are in `docs/settings.md`.

## Owns

- `model.ts`: `parseRegistry` and the typed model of the published `registry.json`; `SUPPORTED_SCHEMA_VERSION`.
- `tree.ts`: `indexRegistry`, the case-insensitive lookups and group-tree walks (`RegistryIndex`).
- `identity.ts`: `remoteIdentity`, a remote URL to lower-case `owner/name`.
- `location.ts`: `findGitLocation`, the git root, worktree, main checkout and remotes of a folder, from files alone.
- `bindings.ts`: the read side of the bindings file: `readBindings`, `bindingStatus`.
- `bind.ts`: the write side of bindings: `verifyFolder`, `verifyBindingPath`, `planFolderBinding` (the folder an add records), `writeBinding`, `defaultCloneParent`, `cloneRepo`.
- `recognize.ts`: `findStanding`, registered, unregistered, bound-folder or elsewhere.
- `impact.ts`: `computeImpact`, the registry README's three tiers for a repo (declared, same domain, other groups under the root).
- `text.ts`: `sanitizeRegistryText`, `quoteRegistryText`, `safeDisplayPath`, `dataBlock`, `footer`: how untrusted text is shown; `LISTED_DESCRIPTION`, the 160 characters lists and search show of a description; `MAX_REASON`, the 500 characters a person's reason for a shared change may run to.
- `answers.ts`: the four bounded answers (`browseAnswer`, `showAnswer`, `impactAnswer`, `searchAnswer`) and `notAvailableAnswer`.
- `settings.ts`: `REPO_REGISTRY`, `repoRegistrySettingsSpec`, `loadRepoRegistrySettings`, and `registryFromAddress`, which reduces a GitHub address typed at the `/repo-registry` prompt to `owner/name`. The setting itself still takes only `owner/name`, and so does `settings.json`.
- `store.ts`: the files in `<state>/builtin/repo-registry/` (the copy, its sync record, `registry.local.json`, `registry.personal.json`, and the write clone `source/` with its install record, scripts marker and lock) and their atomic reads and writes.
- `personal.ts`: `registry.personal.json`, the pure personal edit operations, and `mergePersonal`, which puts personal entries into every read, marked `personal`.
- `checks.ts`: Rad Agent's write rules and their fix-it wording.
- `fragment.ts`: the editor for one registry domain file.
- `change.ts`: `planChange`, each shared change type as exact file writes, a summary, a title and branch words.
- `write-answers.ts`: every text the write flow shows the person or the agent, sanitized.
- `draft.ts`: a repo's `github`, `remote`, `default_branch` and slug from git files alone; `asFolderWrites` and `writtenAsGitHub`, which put an agent's `github` and `remote` in the casing GitHub writes them in.
- `run.ts`: `RunCommand`, the only way this folder spawns a process, and `promptlessGitEnv`, the prompt-off environment for a git call that must never ask.
- `source.ts`: the write-only clone of the registry, the registry's npm scripts run on it, the commit and push, and the cross-process source lock.
- `propose.ts`: `prepareChange` and `openChange`, the two steps the shell puts a confirm dialog between; `pullBody`, the pull request's description, its lists capped so it stays under GitHub's 65,536-character limit (the commit keeps its own short message).
- `credentials.ts`: `borrowGitHubToken`. `github.ts`: every GitHub call, and `fetchErrorWords`, the one set of fixed failure words.
- `codeowners.ts`: GitHub's CODEOWNERS subset and `ownershipOf`: does the person own every file a change touches.
- `pulls.ts`: `checkPull`, `prepareMerge`, `mergeChange` (which can delete the merged branch afterwards) and `ownBranch`; each borrows its own token and returns fixed-word failures.
- `refresh.ts`: `refreshRegistry`. `notices.ts`: `refreshNotice`, `settingsNotice`, `damagedCopyNotice`, `connectFailedNotice` (a registry the person typed that could not be connected: it names it and says nothing changed), `refreshProblemWords`.
- `awareness.ts`: `awarenessSection`, the system-prompt paragraph by standing, and the fixed `HABITS`.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder).
- The published document is untrusted: anyone with write access can push to `published`. `parseRegistry` holds names, `github`, `remote`, `owner_team` and `default_branch` to strict formats, and a rejection names the field path, never a value. Do not make a check stricter than the registry's own contract: one out-of-format string refuses the whole copy for everyone.
- Free strings (`description`, `kind`, `lifecycle`) are only type-checked here; whoever renders them sanitizes them.
- Recognition reads files and never spawns git, so no repo hook runs. No function in `location.ts` or `bindings.ts` throws on an unreadable file.
- The join key is the registry's `github` identity, compared ignoring case.
- `github` is stored as GitHub writes it. The write flow (`add` and `edit`) runs what the agent passed through `writtenAsGitHub`: the folder's casing wins when it names the same repo, an edit keeps the entry's own capitals against an all-lowercase value, and a `remote` in any form takes the casing of the final `github`; a different repo keeps what the agent passed. Only the remote knows GitHub's casing, so `checks.ts` does not rewrite it.
- A stale binding is reported, never removed.
- Personal entries only add. Shared wins every collision (name, group name, or `github`, ignoring case): the personal entry is left out and reported in `clashes`. A pending entry the shared copy now has is `settled` and `settlePromotions` removes it, but only when it waits on the connected registry's pull request; one promoted to another registry, or with none connected, stays a clash and stays in the file.
- `mergePersonal` never mutates the parsed registry, and `indexRegistry` is unchanged, so every read sees personal entries.
- The 500-character description limit is a write rule in `checks.ts`; reads never reject length. New names follow the registry's slug rule (`SLUG`), and `checkRepoEdit` checks only the fields being changed.
- `fragment.ts` handles only the registry's own YAML subset and refuses the rest (anchors, aliases, tags, flow mappings, duplicate keys, mixed line endings and the like) with the file and line, so a person makes that change by hand.
- An edit in `fragment.ts` touches only its own extents: every other byte, comment and line ending stays.
- `planChange` re-reads each written text with `readOutline` against the expected outline; a mismatch refuses and nothing is written.
- Paths come from the registry's documented layout (`registry/<umbrella>/<domain>.yml`), and names must match `SLUG`. `_umbrellas.yml` is never written; a group defined there is refused as a target.
- A promotion belongs to the connected registry only when its `url` equals `pullUrl(registry, number)`; one from another registry is only counted, never checked or dropped.
- `registry.local.json` exists only after the first binding, whether from a bind or from an add that recorded the folder it was drafted from (`planFolderBinding`): a missing file means repo setup never happened (`setupDone` and the command's status read it so). Anything that creates it earlier must change them.
- Everything the agent reads is text we render, and none of it is trusted. Every registry string goes through `sanitizeRegistryText` or `quoteRegistryText`: names, `github`, `remote`, `owner_team`, `default_branch`, `kind`, `lifecycle` and descriptions, even where `parseRegistry` already checked the format. Registry content goes inside `dataBlock` (answers); the awareness section quotes descriptions and shows only sanitized names bare. Our own guidance stays outside.
- Identifiers are capped at their validated maximum (names 200, `github` 140, `remote` and `owner_team` 300) and never lower, so a shown name can always be looked up again; free strings are capped at 100 and descriptions at 160 in lists and the awareness section, 1,000 in `show`.
- Paths from the working folder (`mainCheckout`, a binding, a clone target) are as untrusted as the registry. Show one only through `safeDisplayPath`, which returns it whole or not at all, and inside double quotes so it reads as data; when it returns `undefined`, the text omits the path. The unregistered identity comes from git config and goes through `sanitizeRegistryText`.
- Answer and section sizes come from `ANSWER_CAPS` and `siblingLimit`, never from the registry. A new answer needs a cap and a test on a large registry; `test/unit/extensions/budget.test.ts` holds the prompt-token ceilings for the section and the tool text.
- Impact is the registry's rule as its reference reader (`usedBy` in `scripts/lib/registry.mjs`) implements it, and nothing more: a group that lists the repo itself is not its user. Do not add filters or ranking of our own.

- Network: only `github.ts` talks to GitHub, through an injectable `fetch`. `registry.json` is the exact bytes served, swapped in only after they parse; the commit lives only in `registry.sync.json`. Refresh and the fetchers never throw past their contract.
- Credentials: `Authorization` goes only when `apiBase` is `GITHUB_API`, so the `<PREFIX>_GITHUB_API_URL` test seam never sees a token. A 401 to a request that carried a token is retried once anonymously (a stale token must not break a public registry). A token is never logged, written, or put in a notice, answer or error message. `borrowGitHubToken` caches nothing.
- Processes: every `git`/`gh` call goes through `RunCommand` with `cwd: neutralCwd()`, never a repo folder (a repo-local `credential.helper` is a shell command). No shell, and `git credential fill` gets `GIT_ASKPASS=""` and `GIT_TERMINAL_PROMPT=0`. On POSIX the child has no controlling terminal; pi's TUI owns the terminal.
- Bindings: a folder is bound only after `verifyBindingPath` (or `verifyFolder`, for an add whose entry isn't in the index yet) finds the repo's `github` in its remotes; a worktree is refused (the problem carries `mainCheckout` to offer instead) and its problems are fixed words that echo nothing from the folder. `writeBinding` never overwrites a file it cannot parse, and writes through a temp file and `renameSync`.
- Cloning: `cloneRepo` takes only a GitHub remote in the registry's format, refuses a non-empty target, and runs `git clone -- <remote> <target>` from `neutralCwd()` with prompts off (`promptlessGitEnv`). It sets `GIT_SSH_COMMAND` only when the person has no ssh command of their own.
- Source clone: write-only, never read from. It is reset to `origin/main` and cleaned (never `clean -x`) before each change. `syncSource` reads its origin from `.git/config` with `findGitLocation` and replaces a clone of another registry.
- Registry scripts run only for a change the person asked for, in the clone, with `npm ci --ignore-scripts`, no GitHub token (`scriptEnv`), a timeout each, and sanitized, capped output. Git runs as `git -C <clone>` from `neutralCwd()`; those npm processes are the only ones with a repo folder as cwd.
- Scripts run only inside `inScriptsWindow`, which digests `.git/config` and the hooks. A mismatch, a timeout or a marker left by a crash removes the clone before any later `git -C` (`source.test.ts`).
- Source lock: the clone is shared by every process on the machine, so `prepareChange` holds `files.sourceLock` from before the reset until `openChange` finishes or `prepared.release()`. A change prepared while it is held fails at `clone`.
- Sign-in calls (`openPull`, `mergePull` and the like) throw `access` without a borrowed token, send it only to `GITHUB_API`, and never retry anonymously.
- Only a branch this tool made is ever deleted: `ownBranch` wants the name `<product command>/<words>-<yyyymmdd>-<hhmmss>` and a head in the registry repo itself, and `mergeChange` checks the name again and deletes only after the merge succeeded. A 404, or a 422 saying the reference does not exist, is "already gone"; a 401 or 403 is "refused"; anything else, another 422 included, is "failed". None turns the merge into a failure.
- Response text (check-run names, merge refusals, CODEOWNERS owners) is sanitized before it is shown, a pull request url is built with `pullUrl`, and `pulls.ts` failures are fixed words with no token.
- `fetchPullFiles` throws `too-large` rather than return a partial list, so the ownership check never passes on files it did not see.
- CODEOWNERS is GitHub's documented subset only (no `!`, no `[...]`); `docs/*` stops at one level while `/docs` or `apps/` covers everything inside. `ownsAll` counts `no-owner` files as fine.
- A refresh `detail` is for logs and tests; notices and answers use only `refreshProblemWords` and validated names and dates.

## Pitfalls

- Dangling `members`, `uses` and `parent` names are legal; skip them where used.
- A worktree has a `commondir` file in its git directory; a submodule's git directory does not, so it is not a worktree and has no `mainCheckout`.

## Tests

- `test/unit/registry/*.test.ts`, on temp folders built by `test/support/registry-fixtures.ts`. No git is needed.
- `source.test.ts` and `propose.test.ts` are the exception: they run real git against the fixture registry in `test/support/registry-source.ts` (a bare repo with a fake npm) and fail loudly without it.
- Inject `RunCommand` and `fetch`: no test touches the network or runs real `gh`/`git` credential commands (`run.test.ts` spawns `process.execPath`).
- `untrustedRegistry()` skips `parseRegistry` so a test can feed hostile strings to the renderers; use it for any new rendered field.

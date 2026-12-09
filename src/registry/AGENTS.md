# src/registry

The repo registry's pi-free logic: the validated read model, recognition of where the agent stands, the impact rule, and every string the agent is shown. The sync half (settings, store, credentials, GitHub fetch, refresh, notices) and the bindings writer and cloner (`bind.ts`) live here too. The pi shell that uses all of it is `src/extensions/repo-registry`; the person-facing settings are in `docs/settings.md`.

## Owns

- `model.ts`: `parseRegistry` and the typed model of the published `registry.json`; `SUPPORTED_SCHEMA_VERSION`.
- `tree.ts`: `indexRegistry`, the case-insensitive lookups and group-tree walks (`RegistryIndex`).
- `identity.ts`: `remoteIdentity`, a remote URL to lower-case `owner/name`.
- `location.ts`: `findGitLocation`, the git root, worktree, main checkout and remotes of a folder, from files alone.
- `bindings.ts`: the read side of the bindings file: `readBindings`, `bindingStatus`.
- `bind.ts`: the write side of bindings: `verifyBindingPath`, `writeBinding`, `defaultCloneParent`, `cloneRepo`.
- `recognize.ts`: `findStanding`, registered, unregistered, bound-folder or elsewhere.
- `impact.ts`: `computeImpact`, the registry README's three tiers for a repo (declared, same domain, other groups under the root).
- `text.ts`: `sanitizeRegistryText`, `quoteRegistryText`, `safeDisplayPath`, `dataBlock`, `footer`: how untrusted text is shown.
- `answers.ts`: the four bounded answers (`browseAnswer`, `showAnswer`, `impactAnswer`, `searchAnswer`) and `notAvailableAnswer`.
- `settings.ts`: `REPO_REGISTRY`, `repoRegistrySettingsSpec`, `loadRepoRegistrySettings`.
- `store.ts`: the files in `<state>/builtin/repo-registry/` (`registry.json`, `registry.sync.json`, `registry.local.json`, `registry.personal.json`, and the clone's `source/`, `source.install.json`, `source.scripts`, `source.lock`) and their atomic reads and writes.
- `personal.ts`: `registry.personal.json` (`readPersonal`, `writePersonal`), the pure personal edit operations, and `mergePersonal`, which puts personal entries into the registry every read uses, marked `personal`.
- `checks.ts`: Rad Agent's write rules and fix-it wording (`checkRepo`, `checkRepoEdit`, `checkDomain`, `checkDescription`, `slugFor`, `problemsAnswer`).
- `fragment.ts`: the editor for one registry domain file: `readOutline` and the pure edit primitives (`addRepoEntry`, `setRepoFields`, `removeRepoEntry`, `addListItem`, `removeListItem`, `setGroupDescription`, `newDomainFile`, `yamlScalar`).
- `change.ts`: `Change`, `SourceTree`, `planChange`: each shared change type as exact file writes, a summary, a title and branch words.
- `write-answers.ts`: every text the write flow shows the person or the agent (dialog previews, results, guidance, fixed refusals), sanitized.
- `draft.ts`: `draftFromFolder`, a repo's `github`, `remote`, `default_branch` and slug from git files alone.
- `run.ts`: `RunCommand` and `runCommand`, the only way this folder spawns a process; `neutralCwd`; `promptlessGitEnv`, the prompt-off environment for a git call that must never ask (`cloneRepo` and `source.ts`).
- `source.ts`: Rad Agent's own write-only clone of the registry (`syncSource`), the registry's own npm scripts run on it (`installDeps`, `runRegistryScript`, `inScriptsWindow`), and the commit and push (`sourceTree`, `writeTree`, `commitChange`, `pushBranch`, `readCodeowners`); the cross-process `acquireSourceLock`.
- `propose.ts`: `prepareChange` (preflight, update, edit, install, validate, site, commit, ownership) and `openChange` (push and open the pull request), the two steps the shell puts a confirm dialog between.
- `credentials.ts`: `borrowGitHubToken`. `github.ts`: `fetchPublishedCommit`, `fetchRegistryText`, `RegistryFetchError`, and the calls that need a sign-in (`fetchRepoAccess`, `fetchLogin`, `fetchTeamMembership`, `openPull`, `fetchPull`, `fetchPullFiles`, `fetchChecks`, `fetchCodeowners`, `mergePull`).
- `codeowners.ts`: `parseCodeowners`, `ownersOf` (GitHub's CODEOWNERS subset) and `ownershipOf`, `ownershipWords` (does the person own every file a change touches).
- `pulls.ts`: `checkPull`, `prepareMerge`, `mergeChange`: each borrows its own token and returns fixed-word failures.
- `refresh.ts`: `refreshRegistry`. `notices.ts`: `refreshNotice`, `settingsNotice`, `damagedCopyNotice`, `refreshProblemWords`.
- `awareness.ts`: `awarenessSection`, the system-prompt paragraph by standing, and the fixed `HABITS`.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder).
- The published document is untrusted: anyone with write access can push to `published`. `parseRegistry` holds names, `github`, `remote`, `owner_team` and `default_branch` to strict formats, and a rejection names the field path, never a value. Do not make a check stricter than the registry's own contract: one out-of-format string refuses the whole copy for everyone.
- Free strings (`description`, `kind`, `lifecycle`) are only type-checked here; whoever renders them sanitizes them.
- Recognition reads files and never spawns git, so no repo hook runs. No function in `location.ts` or `bindings.ts` throws on an unreadable file.
- The join key is the registry's `github` identity, compared ignoring case.
- A stale binding is reported, never removed.
- Personal entries only add. Shared wins every collision (name, group name, or `github`, ignoring case): the personal entry is left out and reported in `clashes`. A pending entry whose shared copy now has it is `settled` instead, and `settlePromotions` removes it. `mergePersonal` never mutates the parsed registry (a shared domain that gains personal repos is a copy), and `indexRegistry` is unchanged, so every read sees personal entries.
- The 500-character description limit is a write rule in `checks.ts`; reads never reject length and the read caps are unchanged. New names Rad Agent writes follow the registry's slug rule (`SLUG`). `checkRepoEdit` checks only the fields being changed.
- The registry editor (`fragment.ts`) handles only the registry's own YAML subset and refuses the rest (tabs in indentation, anchors, aliases, tags, complex keys, flow mappings, multi-line flow lists, duplicate keys, document markers, unexpected top-level keys, mixed line endings) with the file and line, so a person makes that change by hand. An edit touches only its own extents: every other byte, comment and line ending stays, and a block-list or flow-list style is kept.
- `planChange` checks every edit by re-reading each written text with `readOutline` against the outline the change should produce; a mismatch refuses ("couldn't edit <path> safely") and nothing is written. A domain's file and parent come from the registry's documented layout: `registry/<umbrella>/<domain>.yml` and `registry/_umbrellas.yml`. Names in a change must match `SLUG`, so every path and summary line is built from slugs. `_umbrellas.yml` is never written to add or move a repo, add a domain or edit a domain; a group defined there is refused as a target.
- A promotion belongs to the connected registry only when its `url` equals `pullUrl(registry, number)`; one from another registry is never checked or dropped through this one, only counted. (`mergePersonal` takes no registry argument, so it settles any pending entry whose `github` or name the shared copy now has.)
- `registry.local.json` exists only after the first bind, so a missing file means repo setup never happened and an existing one (even empty) means it did. The answers (`setupDone`) and the command's status both read it that way; anything that creates the file earlier must change them too.
- Everything the agent reads is text we render, and none of it is trusted. Every registry string goes through `sanitizeRegistryText` or `quoteRegistryText`: names, `github`, `remote`, `owner_team`, `default_branch`, `kind`, `lifecycle` and descriptions, even where `parseRegistry` already checked the format. Registry content goes inside `dataBlock` (answers); the awareness section quotes descriptions and shows only sanitized names bare. Our own guidance stays outside.
- Identifiers are capped at their validated maximum (names 200, `github` 140, `remote` and `owner_team` 300) and never lower, so a shown name can always be looked up again; free strings are capped at 100 and descriptions at 160 in lists and the awareness section, 1,000 in `show`.
- Paths from the working folder (`mainCheckout`, a binding, a clone target) are as untrusted as the registry. Show one only through `safeDisplayPath`, which returns it whole or not at all, and inside double quotes so it reads as data; when it returns `undefined`, the text omits the path. The unregistered identity comes from git config and goes through `sanitizeRegistryText`.
- Answer and section sizes come from `ANSWER_CAPS` and `siblingLimit`, never from the registry. A new answer needs a cap and a test on a large registry; `test/unit/extensions/budget.test.ts` holds the prompt-token ceilings for the section and the tool text.
- Impact is the registry's rule as its reference reader (`usedBy` in `scripts/lib/registry.mjs`) implements it, and nothing more: a group that lists the repo itself is not its user. Do not add filters or ranking of our own.

- Network: only `github.ts` talks to GitHub, through an injectable `fetch`. `registry.json` is the exact bytes served, swapped in only after they parse; the commit lives only in `registry.sync.json`. Refresh and the fetchers never throw past their contract.
- Credentials: `Authorization` goes only when `apiBase` is `GITHUB_API`, so the `<PREFIX>_GITHUB_API_URL` test seam never sees a token. A 401 to a request that carried a token is retried once anonymously (a stale token must not break a public registry). A token is never logged, written, or put in a notice, answer or error message. `borrowGitHubToken` caches nothing.
- Processes: every `git`/`gh` call goes through `RunCommand` with `cwd: neutralCwd()`, never a repo folder (a repo-local `credential.helper` is a shell command). No shell, and `git credential fill` gets `GIT_ASKPASS=""` and `GIT_TERMINAL_PROMPT=0`. On POSIX the child has no controlling terminal; pi's TUI owns the terminal.
- Bindings: a folder is bound only after `verifyBindingPath` finds the repo's `github` in its remotes; a worktree is refused (the problem carries `mainCheckout` to offer instead) and its problems are fixed words that echo nothing from the folder. `writeBinding` never overwrites a file it cannot parse, and writes through a temp file and `renameSync`.
- Cloning: `cloneRepo` takes only a GitHub remote in the registry's own format, refuses a non-empty target, and runs `git clone -- <remote> <target>` from `neutralCwd()` with prompts off (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `GIT_ASKPASS=""`). `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` (all of it built by `promptlessGitEnv` in `run.ts`, which `source.ts` also uses) is set only when the person has no `GIT_SSH_COMMAND`, `GIT_SSH` or global `core.sshCommand` of their own; overriding those would break their clone. The 10-minute timeout is the backstop.
- Source clone: the clone is write-only and reads never use it. It lives only at `files.source` and is reset to `origin/main` and cleaned (never `clean -x`, so `node_modules` stays) before each change. Registry scripts run only for a change the person asked for, from the clone's folder, with `npm ci --ignore-scripts`, no GitHub token in their environment (`scriptEnv`), a timeout each, and their output untrusted (sanitized, 40 lines). Those npm processes are the only ones that run with a repo folder as their cwd. Git runs inside the clone with `git -C <clone>` from `neutralCwd()`; that is safe because `git clone` writes the clone's `.git/config` and hooks itself. Registry scripts run only inside a marked window (`inScriptsWindow`: the `files.sourceScripts` marker, a digest of `.git/config` and the non-sample hooks), after which the digest is compared on every exit. A mismatch, a script that timed out, or a marker left by a crash removes the clone before any later `git -C` runs in it. `syncSource` reads the clone's origin from `.git/config` with `findGitLocation` (as configured: `git remote get-url` expands `insteadOf`) and replaces a clone of another registry.
- Source lock: the clone is shared by every Rad Agent process on the machine, so `prepareChange` holds `files.sourceLock` (`{ pid, at }`, stale when the pid is gone or 30 minutes old) from before the clone is reset until `openChange` finishes or the caller calls `prepared.release()`. A change prepared while it is held fails at `clone`.
- Write calls (`openPull`, `mergePull` and the other sign-in calls) need a borrowed token (without one they throw `access` before any request), send it only to `GITHUB_API`, and never retry anonymously. Response text (check-run names, a merge refusal `message`, CODEOWNERS owners) is sanitized before it is shown. A pull request url is built with `pullUrl`, never taken from a response. `pulls.ts` failure texts are fixed words and never carry a `detail` or a token.
- CODEOWNERS is GitHub's documented subset only (no `!`, no `[...]`); `docs/*` stops at one level while a literal directory name (`/docs`, `apps/`) covers everything inside it. `ownsAll` counts `no-owner` files as fine.
- A refresh `detail` is for logs and tests; notices and answers use only `refreshProblemWords` and validated names and dates.

## Pitfalls

- Dangling `members`, `uses` and `parent` names are legal; skip them where used.
- A worktree has a `commondir` file in its git directory; a submodule's git directory does not, so it is not a worktree and has no `mainCheckout`.

## Tests

`test/unit/registry/*.test.ts`, on temp folders built by `test/support/registry-fixtures.ts`; no git needed, except `source.test.ts` and `propose.test.ts`, which run real git against the fixture registry in `test/support/registry-source.ts` (a bare repo with a fake npm) and fail loudly without it. Inject `RunCommand` and `fetch`: no test touches the network or runs real `gh`/`git` credential commands (`run.test.ts` spawns `process.execPath`). `untrustedRegistry()` skips `parseRegistry` so a test can feed hostile strings to the renderers; use it for any new rendered field.

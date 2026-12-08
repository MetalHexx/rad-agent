# src/registry

The repo registry's pi-free logic: the validated read model, recognition of where the agent stands, the impact rule, and every string the agent is shown. Refresh and the bindings writer join it in later tasks.

## Owns

- `model.ts`: `parseRegistry` and the typed model of the published `registry.json`; `SUPPORTED_SCHEMA_VERSION`.
- `tree.ts`: `indexRegistry`, the case-insensitive lookups and group-tree walks (`RegistryIndex`).
- `identity.ts`: `remoteIdentity`, a remote URL to lower-case `owner/name`.
- `location.ts`: `findGitLocation`, the git root, worktree, main checkout and remotes of a folder, from files alone.
- `bindings.ts`: the read side of the bindings file: `readBindings`, `bindingStatus`.
- `recognize.ts`: `findStanding`, registered, unregistered, bound-folder or elsewhere.
- `impact.ts`: `computeImpact`, the registry README's three tiers for a repo (declared, same domain, other groups under the root).
- `text.ts`: `sanitizeRegistryText`, `quoteRegistryText`, `safeDisplayPath`, `dataBlock`, `footer`: how untrusted text is shown.
- `answers.ts`: the four bounded answers (`browseAnswer`, `showAnswer`, `impactAnswer`, `searchAnswer`) and `notAvailableAnswer`.
- `awareness.ts`: `awarenessSection`, the system-prompt paragraph by standing, and the fixed `HABITS`.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder).
- The published document is untrusted: anyone with write access can push to `published`. `parseRegistry` holds names, `github`, `remote`, `owner_team` and `default_branch` to strict formats, and a rejection names the field path, never a value. Do not make a check stricter than the registry's own contract: one out-of-format string refuses the whole copy for everyone.
- Free strings (`description`, `kind`, `lifecycle`) are only type-checked here; whoever renders them sanitizes them.
- Recognition reads files and never spawns git, so no repo hook runs. No function in `location.ts` or `bindings.ts` throws on an unreadable file.
- The join key is the registry's `github` identity, compared ignoring case.
- A stale binding is reported, never removed.
- Everything the agent reads is text we render, and none of it is trusted. Every registry string goes through `sanitizeRegistryText` or `quoteRegistryText`: names, `github`, `remote`, `owner_team`, `default_branch`, `kind`, `lifecycle` and descriptions, even where `parseRegistry` already checked the format. Registry content goes inside `dataBlock` (answers); the awareness section quotes descriptions and shows only sanitized names bare. Our own guidance stays outside.
- Identifiers are capped at their validated maximum (names 200, `github` 140, `remote` and `owner_team` 300) and never lower, so a shown name can always be looked up again; free strings are capped at 100 and descriptions at 160.
- Paths from the working folder (`mainCheckout`, a binding, a clone target) are as untrusted as the registry. Show one only through `safeDisplayPath`, which returns it whole or not at all; when it returns `undefined`, the text omits the path. The unregistered identity comes from git config and goes through `sanitizeRegistryText`.
- Answer and section sizes come from `ANSWER_CAPS` and `siblingLimit`, never from the registry. A new answer needs a cap and a test on a large registry.
- Impact is the registry README's rule and nothing more: do not add filters or ranking of our own.

## Pitfalls

- Dangling `members`, `uses` and `parent` names are legal; skip them where used.
- A worktree has a `commondir` file in its git directory; a submodule's git directory does not, so it is not a worktree and has no `mainCheckout`.

## Tests

`test/unit/registry/*.test.ts`, on temp folders built by `test/support/registry-fixtures.ts`; no git needed. `untrustedRegistry()` skips `parseRegistry` so a test can feed hostile strings to the renderers; use it for any new rendered field.

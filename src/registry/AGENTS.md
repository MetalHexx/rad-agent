# src/registry

The repo registry's pi-free logic: the validated read model and recognition of where the agent stands. Impact, answers, refresh and the bindings writer join it in later tasks.

## Owns

- `model.ts`: `parseRegistry` and the typed model of the published `registry.json`; `SUPPORTED_SCHEMA_VERSION`.
- `tree.ts`: `indexRegistry`, the case-insensitive lookups and group-tree walks (`RegistryIndex`).
- `identity.ts`: `remoteIdentity`, a remote URL to lower-case `owner/name`.
- `location.ts`: `findGitLocation`, the git root, worktree, main checkout and remotes of a folder, from files alone.
- `bindings.ts`: the read side of the bindings file: `readBindings`, `bindingStatus`.
- `recognize.ts`: `findStanding`, registered, unregistered, bound-folder or elsewhere.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder).
- The published document is untrusted: anyone with write access can push to `published`. `parseRegistry` holds names, `github`, `remote`, `owner_team` and `default_branch` to strict formats, and a rejection names the field path, never a value. Do not make a check stricter than the registry's own contract: one out-of-format string refuses the whole copy for everyone.
- Free strings (`description`, `kind`, `lifecycle`) are only type-checked here; whoever renders them sanitizes them.
- Recognition reads files and never spawns git, so no repo hook runs. No function in `location.ts` or `bindings.ts` throws on an unreadable file.
- The join key is the registry's `github` identity, compared ignoring case.
- A stale binding is reported, never removed.

## Pitfalls

- Dangling `members`, `uses` and `parent` names are legal; skip them where used.
- A worktree has a `commondir` file in its git directory; a submodule's git directory does not, so it is not a worktree and has no `mainCheckout`.

## Tests

`test/unit/registry/*.test.ts`, on temp folders built by `test/support/registry-fixtures.ts`; no git needed.

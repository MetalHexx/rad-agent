# src/extensions/repo-registry

The repo registry on pi: its prompt section, the six `repo_registry_*` tools and `/repo-registry`. The logic is in [src/registry](../../registry/AGENTS.md), and the rules every built-in keeps are in [src/extensions](../AGENTS.md).

## Owns

- `index.ts`: settings and tools at load, the copy, standing and fixed prompt section at each `session_start`, and the background refresh with its notices. `session.ts` is the `RegistrySession` the tools read at call time.
- `tools.ts` the query, bind and write tools; `write.ts` the write flow (`runWriteFlow`); `shared.ts` the `SharedPort` for shared changes; `bind.ts` the confirm-first bind and clone flow shared with `command.ts`.

## Rules

- The section is fixed per session: built at `session_start` from one index snapshot, chosen once at the first `before_agent_start` (plain, or with the habits under a `customPrompt`), then never changed. A refresh updates the tools' data, not the section.
- The index is rebuilt (`rebuildIndex`) from the shared copy plus the personal entries at session start, after every applied refresh and after every personal write (`updatePersonal`, which re-reads the file first). A pending promotion of the connected registry that the shared copy now has is settled at session start and after a refresh; one opened on another registry is kept, hidden as a clash.
- `withWriteLock` serializes the personal-file writes of `repo_registry_write`: exactly one caller holds it per piece of work, and nothing called from inside it takes it again. Bind does not take it; the command takes it only around its one `port.check`; an add records its folder inside the lock without taking it again.
- Two startup notices come from personal entries, only for a startup with a UI: an error when the personal file cannot be read (its entries are left out), and an info line naming personal entries hidden by a shared name or `github`.
- The tool set is decided at load from `settings.registry`: connected means six tools, not connected means none, and a registry the command connects later needs a `/reload`. Tool text is fixed: no counts, dates or names from the registry.
- The refresh is never awaited by a handler and never throws; it checks `PI_OFFLINE` and the session's `epoch` when it lands, and starts only for a `startup` in tui or rpc mode.
- `notify` is guarded and only called for a startup with a UI, and never after `session_shutdown`.
- Bind confirmation is enforced in code: `repo_registry_bind` does nothing without a UI, and `bind.ts` asks the person before it records or clones. No parameter skips the question. An `add` from the repo's own folder is the one other write that records a binding, and the person's one yes names the folder.
- Confirmation for `repo_registry_write` is enforced in `runWriteFlow`: without a UI nothing runs (`WRITE_NO_UI`), and no parameter answers or skips a dialog.
- `add` and `add_domain` open a select (keep personal, share, cancel; no share into a personal domain waiting on a pull request). An `add` for the folder's own repo adds a line to that select naming the folder to record (a worktree's main checkout, or why none, an unreadable bindings file included) and the folder it replaces, if one is recorded under that name. A personal `edit`, `move`, `remove` or `edit_domain` asks a confirm with before and after. Checks run before any dialog, on the changed fields only.
- Refused for good, with fixed words: a name change, `edit_domain` on an umbrella or deployable, removing a shared domain, moving a shared repo into a personal domain, and any entry waiting on a pull request.
- Shared changes (`shared.ts`) take two yeses, and no GitHub request is made before the first: the "Share it" select for `add` and `add_domain`, otherwise "Propose this change?" with a preview. `prepareChange` runs, then an optional text box asks why (the reason, shown in the confirm and put in the pull request), then "Open this pull request?" shows the summary, reason, files and owners; `openChange` pushes only after it. The agent has no parameter for the reason.
- A no or a throw there calls `prepared.release()` in a `finally`, so the clone's lock never outlives the flow.
- The personal file is written only after the pull request opens: `add` and `share` keep personal stand-ins pending under one number; an edit, move, remove or domain edit keeps no record. An `add` records its folder only once its entry is saved: after the keep, or after the pull request opened and the stand-in exists. A folder that can't be recorded never undoes the entry.
- `check` asks before contacting GitHub unless `/repo-registry` made the call (`confirmed`). A closed, unmerged pull request offers keep, drop or decide later for the entries pending under the connected registry's url only.
- `merge` asks before any request, refuses unless the pull request is open, its checks passed and the person owns every file, then asks again. The merge is pinned to the head the checks were read at. When the branch is one Rad Agent made in the registry repo itself (`ownBranch`), the second question is a select, Merge, Merge and delete the branch, or Cancel; the delete runs only after a successful merge and its failure never undoes the merge. Closing without a merge never deletes a branch.
- The port never takes `withWriteLock`: `runWriteFlow` holds it per tool call and the command wraps its one `port.check`. The command lists every pending pull request and alone passes `confirmed` and `forPerson`.
- The offer to register an unregistered GitHub repo rides on query answers, once a session (`session.offered`), never on the not-available answer or in the section. Write-flow guidance lives in its answers, not the tool text, to save budget.
- Registry text reaches the agent only from `src/registry/`, sanitized. The shell never formats a registry string itself.
- `test/unit/extensions/budget.test.ts` holds the token ceilings (connected 1,700, awareness block 600). The connected ceiling rose once, from 1,400, for the write tool; from 1,700 on, a text change that breaks one is shortened, never given a bigger ceiling.

## Pitfalls

- `PI_OFFLINE` is read inside `session_start`, never at factory time: pi's `main()` sets it after the host built the factories. The refresh is never awaited, never notifies after `session_shutdown`, and its section text is fixed for the session (the prompt cache).

## Tests

- `test/unit/extensions/repo-registry*.test.ts` on the fake pi; `budget.test.ts` holds the ceilings.
- `repo-registry.integration.test.ts` runs the stub model against `dist/` and, with `RAD_AGENT_TEST_NETWORK=1`, the real registry.
- That registry is private, so the live test is local only: it is skipped whenever `CI` is set, and otherwise a failed read (including a 404 from the wrong account) fails it.

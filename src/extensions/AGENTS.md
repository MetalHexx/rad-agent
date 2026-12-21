# src/extensions

The built-in pi extensions every build ships, one folder each: `branding` (the startup header and the terminal title), `welcome` (the sign-in window, shown while no model provider is usable), `repo-registry` (the repo registry's prompt section, query tools, bind tool, write tool and `/repo-registry` command), `team` (`/team` and the command guard) and `work` (`/work`, the startup notice and the agent's two tools). Each is a thin shell over pi's public extension API.

## Owns

- `branding/index.ts`: `createBrandingExtension` registers the header and the title, and keeps the title's re-assert timers (`TITLE_REASSERT_DELAYS_MS`).
- `welcome/index.ts`: `createWelcomeExtension` and `noUsableProvider`, which reads pi's startup snapshot: `ctx.model` (when nothing is chosen pi reports a placeholder with provider, id and api all `"unknown"`, never `undefined`) and `ctx.modelRegistry.getAvailable()`.
- `repo-registry/index.ts`: `createRepoRegistryExtension`: settings and tools at load, the copy, standing and fixed prompt section at each `session_start`, and the background refresh with its notices. `session.ts` is the `RegistrySession` the tools read at call time; `tools.ts` the query, bind and write tools; `write.ts` the write flow (`runWriteFlow`); `shared.ts` the `SharedPort` for shared changes; `bind.ts` the confirm-first bind and clone flow shared with `command.ts` (`/repo-registry`). The logic is in `src/registry`.
- `team/index.ts`: `createTeamExtension` registers `/team` (`command.ts`, a thin screen over `src/team`) and the guard, `registerTeamGuard`, a `tool_call` handler that blocks a tool's string `command` when `blocksCommand` says so. It adds no tool and no prompt text. It is a function of its own so another built-in can register it too and switching one off keeps the guard.
- `work/index.ts`: `createWorkExtension` registers `/work` (`command.ts`: connect if needed, then the list), the startup check and the guard (`registerTeamGuard`, so it protects the repo even with `team` switched off). `session.ts` is the `WorkSession` the command and the agent's tool share, and `onTeamRepo`, a GitHub call on its connected repo; `open.ts` is `openItem`, the one way an item gets on screen and the person's choice acted on, which answers with how it went (`Opened`); `screen.ts` puts `viewOf` on the panel in an overlay (tui) or in a select as plain text (rpc, the body cut at 4,000 characters); `tools.ts` the two tools and the prompt section; `agent.ts` the `AgentSide`; `instructions.ts` reads, composes, changes and removes the layered instructions. The logic is in `src/work`.
- `dialogs.ts`: `say`, the one notice of `team` and `work`, guarded, with info painted in the brand's colours in the terminal only; and `dialogsOf`, pi's dialogs as the team's `Dialogs`. `settle-change.ts`: `settleChange`, what comes after a change to the shared repo was opened (approve now, leave it, merge), for `/team` and the team's instructions alike.
- The host lists each factory in `src/host/run.ts` as a built-in (`builtin:branding`, `builtin:welcome`, `builtin:repo-registry`, `builtin:team`, `builtin:work`); `-builtin:welcome` switches one off. A name must not collide with pi's own built-ins.

## Rules

- Type-only imports from pi (`import type`). Loading pi at runtime is `src/host`'s job; the boundary test fails otherwise.
- Logic and screens live outside the extension folder: `src/tui-components/` for what is drawn (`create...Component`, `formatTitle`), `src/<concern>/` for anything else. A shell only subscribes to events and hands the screen to pi.
- Draw with `src/tui-components` for identity (banner, notices) and for a window with a fill of its own, and with pi's theme for everything else. Read the `rad-agent-ux` skill before changing what the user sees.
- Never block startup: pi awaits `session_start` handlers, so do not await an overlay in one, and wrap every read of `ctx` in `try`/`catch`.
- Guard `ctx.ui.notify` (`say` does) and similar calls: after `/new` and `/reload` an old context is stale and throws.
- Per-session state belongs in the factory's closure, not in module scope; pi resets extension UI on reload and `/new`.
- Keep source strings ASCII.

### repo-registry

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

### team

- The connected repo is read from `settings.json` at every `tool_call` and every `/team`, never cached, so connecting mid-session counts at once. `/reload` is not needed.
- The guard lets a command through on any error in its handler: a throw would make pi block every command. Whether its words name `/work` is asked of pi at each block (`getCommands`), never passed in, since both built-ins register it and either can be off.
- An info notice that follows another at once replaces it on screen, so what belongs together (`stillNeeded`) goes in one.
- `/team` re-reads the team file from GitHub each time it opens and again right before a change; a different blob than the one shown stops the change and shows a fresh view. A GitHub failure is shown as fixed words and never as current data. Setting up a repo that has no team file calls `connectRepo` with the connected repo, so neither the way in nor the address is asked again.
- `seen.json` is rewritten at every successful look; it only holds text that may be out of date (the guard's main branch name).

### work

- The connected repo is `team`'s `settings.json`, read at each use. `PI_OFFLINE` is read inside `session_start`; the one background `fetchBoard({ drafts: false })` is never awaited, runs only for a `startup` or `new` in tui or rpc with a team connected, writes `seen.json`, and shows one notice only if nothing replaced the session; a failure shows nothing.
- `session.read` is about what the agent was handed, never the screen: `openItem` does not set it. Without `session.agent`, Ask Agent, Request changes, Revise and New Intent are not offered.
- Accept takes one confirm naming the item; decline a reason, then one confirm; submit none. A no returns to the panel. A refusal with a `changed` item reopens the panel with the refusal as its message and what changed since the text that was on screen, and sends no notice, which the panel would cover; any other refusal closes it with one. A reason typed before a failure goes back to the input box if it is empty.
- After a save the panel's message says what is left to do (`savedMessage`), and the agent is told the save stands whatever the person did then. Tell it by `Opened`'s kind (`openedForAgent`, `savedForAgent`), never with the person's notice: one that ended in "Nothing was done" made it save again.
- Two tools: `work_items` (always on, parameters exactly `{ type: "object", properties: {} }`, no snippet or guideline) and `work_item` (`defaultActive: false`, sequential, fixed text). The section is named `work_items`, chosen at the first `before_agent_start` from `session.seen()` and then fixed; the role only words it. `work_items`, `AgentSide.start` and `handOver` add `work_item` with `setActiveTools([...getActiveTools(), "work_item"])`, never remove it (adding keeps the prompt cache, removing does not).
- `work_item` has no accept, decline or submit action and nothing in its parameters answers a confirmation; `action` is a plain string, not an enum, so an unlisted one gets an answer and not a validation error. Every write needs a UI. All ask their own confirm first except `save` of a new or own intent, which is saved after the person's agreement in the chat (the interview instruction asks for it; code does not check) and opened on screen, still a draft until they submit it; `save` and `request_changes` stop on a blob that is not the one in `session.read` and return the newer text. The agent reads a document only inside `dataBlock`.
- An instruction is taken away only by `remove: true` on its own: with text beside it nothing is done, and empty text only reads the layers. A change to the team's file, a removal too, opens nothing when the file is no longer the one that was shown. A change reaches the agent when it is next given the topic (`work_items`, New Intent, a hand-over), at the latest in the next chat, which is what the person is told.
- `instructionsToStart` also tells the agent who the person is, from `session.seen()` only: no request is made for it.
- `handOver` sends one hidden message: the item, `handOverText` and the topic's instructions (`briefing` for Ask Agent). Ask Agent and Revise make the agent speak first (a turn when idle, a follow-up when not); Request changes starts no turn, because the person speaks first. The extension makes no model request of its own.
- The text kit is built before the overlay opens (`PLAIN_KIT` when missing); the panel guards `tui.terminal.rows` because a render can come after the session was replaced.

## Pitfalls

- `repo-registry` reads `PI_OFFLINE` inside `session_start`, never at factory time: pi's `main()` sets it after the host built the factories. The refresh is never awaited, never notifies after `session_shutdown`, and its section text is fixed for the session (the prompt cache).
- pi rewrites the terminal title after `session_start` handlers and after slow startup checks, so `branding` re-asserts it on a timer. Clear those timers on `session_shutdown`: a stale one throws inside pi's fatal `uncaughtException` handler.
- With nothing signed in, the welcome is centred over the header's lower rows (the versions line too). That is expected; the header alone shows after one key.
- The welcome keeps no marker. A `<state>/builtin/welcome.json` from an earlier version is ignored and never deleted.
- The banner is static art for the name "Rad Agent". Under another product name both header and welcome fall back to the one-line title.

## Tests

- `test/unit/extensions/` with `fake-pi.ts`: a fake pi and fake themes. It has a usable provider by default, so welcome tests pass `model: PI_NO_MODEL, available: []`.
- `team.test.ts` runs `/team` and the guard on the fake pi against the in-memory GitHub; `team.integration.test.ts` runs them in real pi over RPC against that GitHub behind a local server (`test/support/github-world-server.ts`).
- `work-agent.test.ts` runs the two tools and `AgentSide`, and `work-instructions.test.ts` the instructions, on the fake pi against the in-memory GitHub, both set up by `work-harness.ts`; `budget.test.ts` holds the work section's own 100-token ceiling and `work_item`'s 450, both full: trade words, never raise them.
- `work-open.test.ts` runs `openItem` in the states that matter: refused because the text changed, after a save, and what the agent hears of it. `terminal` in `work-harness.ts` is the fake `ui.custom` that panels open on.
- `work.test.ts` runs `/work`, the panel and the startup check on the fake pi against the in-memory GitHub; `work.integration.test.ts` runs them in real pi over RPC, and the panel in a pty (Linux and macOS only).
- `work-flow.integration.test.ts` plays four whole flows in real pi over RPC (alone; two people with a request for changes; the gate holding; switching `work` or `team` off), switching `world.login` between restarts to play each person.
- `welcome.integration.test.ts` runs real pi with a probe extension, so the no-provider check is proven without a pty.
- The no-provider and signed-in screens are checked in a real terminal by `test/integration/tui.integration.test.ts` (Linux and macOS only).
- `repo-registry.integration.test.ts` runs the stub model against `dist/` and, with `RAD_AGENT_TEST_NETWORK=1`, the real registry.
- That registry is private, so the live test is local only: it is skipped whenever `CI` is set, and otherwise a failed read (including a 404 from the wrong account) fails it.
- The by-eye checklist is in `docs/maintaining.md`.

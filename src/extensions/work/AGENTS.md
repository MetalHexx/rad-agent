# src/extensions/work

`/work`, the startup check, the panel on screen and the agent's two tools on pi. The logic is in [src/work](../../work/AGENTS.md), and the rules every built-in keeps are in [src/extensions](../AGENTS.md).

## Owns

- `index.ts`: registers all of it, and the guard (`registerTeamGuard`), so that it protects the repo even with `team` switched off. `command.ts` is `/work`: connect if needed, then the list.
- `session.ts`: the `WorkSession` the command and the agent's tools share, and `onTeamRepo`, a GitHub call on its connected repo.
- `open.ts`: `openItem`, the one way an item gets on screen and the person's choice acted on, which answers with how it went (`Opened`). `screen.ts` puts `viewOf` on the panel in an overlay (tui) or in a select as plain text (rpc, the body cut at 4,000 characters).
- `tools.ts`: the two tools and the prompt section. `agent.ts`: the `AgentSide`. `instructions.ts`: reads, composes, changes and removes the layered instructions.

## Rules

- The connected repo is `team`'s `settings.json`, read at each use. `PI_OFFLINE` is read inside `session_start`; the one background `fetchBoard({ drafts: false })` is never awaited, runs only for a `startup` or `new` in tui or rpc with a team connected, writes `seen.json`, and shows one notice only if nothing replaced the session; a failure shows nothing.
- `session.read` is what the agent was handed, `session.onScreen` what the person last had on the panel, and neither stands for the other. The agent may have read a newer text than the person: `request_changes` then brings the panel back instead of asking. One that was never on screen in this session is asked about right away: the person may have read it on GitHub, and says yes to the list. A save that someone else overtook is not read either, and both are told. Without `session.agent`, Ask Agent, Request changes, Revise and New Intent are not offered.
- Accept takes one confirm naming the item; decline a reason, then one confirm; submit none. A no returns to the panel. A refusal with a `changed` item reopens the panel with the refusal as its message and what changed since the text that was on screen, and sends no notice, which the panel would cover; any other refusal closes it with one. A reason typed before a failure goes back to the input box if it is empty.
- After a save the panel's message says what is left to do (`savedMessage`), and the agent is told the save stands whatever the person did then. Tell it by `Opened`'s kind (`openedForAgent`, `savedForAgent`), never with the person's notice: one that ended in "Nothing was done" made it save again.
- Two tools: `work_items` (always on, parameters exactly `{ type: "object", properties: {} }`, no snippet or guideline) and `work_item` (`defaultActive: false`, sequential, fixed text). The section is named `work_items`, chosen at the first `before_agent_start` from `session.seen()` and then fixed; the role only words it. `work_items`, `AgentSide.start` and `handOver` add `work_item` with `setActiveTools([...getActiveTools(), "work_item"])`, never remove it (adding keeps the prompt cache, removing does not).
- `work_item` has no accept, decline or submit action and nothing in its parameters answers a confirmation; `action` is a plain string, not an enum, so an unlisted one gets an answer and not a validation error. Every write needs a UI. All ask their own confirm first except `save` of a new or own intent, which is saved after the person's agreement in the chat (the interview instruction asks for it; code does not check) and opened on screen, still a draft until they submit it; `save` and `request_changes` stop on a blob that is not the one in `session.read` and return the newer text. The agent reads a document only inside `dataBlock`.
- An instruction is taken away only by `remove: true` on its own: with text beside it nothing is done, and empty text only reads the layers. A change to the team's file, a removal too, opens nothing when the file is no longer the one that was shown. A change reaches the agent when it is next given the topic (`work_items`, New Intent, a hand-over), at the latest in the next chat, which is what the person is told.
- `instructionsToStart` also tells the agent who the person is, from `session.seen()` only: no request is made for it.
- `handOver` sends one hidden message: the item, `handOverText` and the topic's instructions (`briefing` for Ask Agent). Ask Agent and Revise make the agent speak first (a turn when idle, a follow-up when not); Request changes starts no turn, because the person speaks first. The extension makes no model request of its own.
- The text kit is built before the overlay opens (`PLAIN_KIT` when missing); the panel guards `tui.terminal.rows` because a render can come after the session was replaced.

## Tests

- `work-agent.test.ts` runs the two tools and `AgentSide`, and `work-instructions.test.ts` the instructions, on the fake pi against the in-memory GitHub, both set up by `work-harness.ts`; `budget.test.ts` holds the work section's own 100-token ceiling and `work_item`'s 450, both full: trade words, never raise them.
- `work-open.test.ts` runs `openItem` in the states that matter: refused because the text changed, after a save, and what the agent hears of it. `terminal` in `work-harness.ts` is the fake `ui.custom` that panels open on.
- `work.test.ts` runs `/work`, the panel and the startup check on the fake pi against the in-memory GitHub; `work.integration.test.ts` runs them in real pi over RPC, and the panel in a pty (Linux and macOS only).
- `work-flow.integration.test.ts` plays four whole flows in real pi over RPC (alone; two people with a request for changes; the gate holding; switching `work` or `team` off), switching `world.login` between restarts to play each person.

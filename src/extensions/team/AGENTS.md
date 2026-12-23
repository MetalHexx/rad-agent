# src/extensions/team

`/team` and the command guard on pi. It adds no tool and no prompt text. The logic is in [src/team](../../team/AGENTS.md), and the rules every built-in keeps are in [src/extensions](../AGENTS.md).

## Owns

- `index.ts`: registers `/team` and the guard. `registerTeamGuard` is a `tool_call` handler that blocks a tool's string `command` when `blocksCommand` says so, and a function of its own so `work` registers it too: switching one off keeps the guard.
- `command.ts`: `/team`, a thin screen over `src/team`.

## Rules

- The connected repo is read from `settings.json` at every `tool_call` and every `/team`, never cached, so connecting mid-session counts at once. `/reload` is not needed.
- The guard lets a command through on any error in its handler: a throw would make pi block every command. Whether its words name `/work` is asked of pi at each block (`getCommands`), never passed in, since both built-ins register it and either can be off.
- An info notice that follows another at once replaces it on screen, so what belongs together (`stillNeeded`) goes in one.
- `/team` re-reads the team file from GitHub each time it opens and again right before a change; a different blob than the one shown stops the change and shows a fresh view. A GitHub failure is shown as fixed words and never as current data. Setting up a repo that has no team file calls `connectRepo` with the connected repo, so neither the way in nor the address is asked again.
- `seen.json` is rewritten at every successful look; it only holds text that may be out of date (the guard's main branch name).

## Tests

- `team.test.ts` runs `/team` and the guard on the fake pi against the in-memory GitHub; `team.integration.test.ts` runs them in real pi over RPC against that GitHub behind a local server (`test/support/github-world-server.ts`).

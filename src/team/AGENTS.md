# src/team

A team's pi-free logic: which shared repo it uses, who is on it and who the product owners are, setting a repo up, the
three layers of instructions, the rule for which agent commands are blocked, and every sentence about them. The screen
that uses it is `/team` in [src/extensions/team](../extensions/team/AGENTS.md); the GitHub calls are in [src/github](../github/AGENTS.md).

## Owns

- `fields.ts`: a small tolerant reader for the YAML these files use (top-level keys and their extents, scalars, flow and block lists, comments, the facts at the top of a document). It takes lines and knows nothing of teams.
- `team-file.ts`: `team/team.yml`: `readTeamFile`, `newTeamFile`, `editTeamFile` (add, remove, change roles), `isProductOwner`, `productOwners`, `membersCalled` (who a typed name means).
- `settings.ts`: `TEAM`, `teamSettingsSpec` (one key, `repo`), `loadTeamSettings`, and `readSeen`/`writeSeen` for `seen.json`.
- `shared.ts`: `withGitHub` (a sign-in per call, fixed-word failures), `TeamNow` and the `Team` query (`TEAM_FIELDS`, `fetchTeam`).
- `connect.ts`: `connectTeam` and `connectRepo` (a repo already chosen), setting up through a `Dialogs` interface with no pi type. `change.ts`: `proposeChange` and `mergeProposed`, one file changed or removed (`TeamChange`) as a pull request (`OpenedChange`, with who can approve it).
- `instructions.ts`: `composeInstructions` (default, team, person, two fixed lines), `replacesDefault`, `fetchTeamLayers`, `layerPath`, `writeTeamLayer`, `readPersonLayer`/`writePersonLayer`/`removePersonLayer`, `MAX_LAYER`.
- `guard.ts`: `blocksCommand`, the rule for which shell commands touch the shared repo's decisions. `words.ts`: every sentence a person or the agent sees, but for those about one change to who is on the team (`PersonChange`), which are in `change-words.ts`.

## Rules

- Import nothing from pi, not even types, and no mention of `@earendil-works/` (`host-boundary.test.ts` checks the folder). Every sentence lives in one of the two words files: ASCII, fixed, never a token. Text from GitHub or a file goes through `sanitizeText` on its way in; `team.yml` is read raw and cleaned where it is shown.
- `seen.json` is only for text that may be out of date (the prompt's role line, the guard's main branch name). Never decide from it what the shared repo should answer for.
- A team file edit changes only its own lines, reads the result again and compares it with what was meant; a mismatch is `unreadable` and nothing is written. A key, role or block it does not know is skipped by indentation and never removed. A newer `version` is read as far as it can be and never edited.
- Shared with the registry on purpose, and changed with care because the shared repo sees the result: `yamlScalar` (`../registry/fragment.js`, how `team.yml` writes a value) and, in the guard, `findGitLocation` and `remoteIdentity` (`../registry/location.js`, `../registry/identity.js`).
- Setup writes nothing to GitHub before the person's yes, and saves nothing locally until the repo holds the team's files in one commit. A protected main branch is reported, not worked around.
- `blocksCommand` reads the command and the folder's git files (`findGitLocation`, `remoteIdentity`), never runs git and never throws. It is a guard against accidents, not a sandbox: a command it cannot follow (a script file, `--input`, an encoded command) is let through, and the documents say so.
- The format of an instructions file is read and written in one place. `writeTeamLayer` keeps every entry at its top, and like a team file edit it reads its result again: a text that would change how the file is read is not written.
- A title or a question about a person names their account when their name is another (`accountWords`): the account gets the role, and the name can be anything.
- `fetchTeamLayers` takes our own fixed topic words, never typed text; a name that is not a topic throws.

## Pitfalls

- An empty repo answers 409 to the `git/*` calls: seed it with `putFile` first. A repo just made with `auto_init` can too, for a moment; setup retries three times a second apart through the injected `sleep`. A merge just after a pull request opens can answer 405 the same way.
- GitHub sends a file it cut short with no text, so a reader asks `isTruncated` before it asks for the text (`readTeamBlob`, `readLayerBlob`).
- A pull request's description takes 300 characters of a `TeamChange`'s `what` (`pullBody`), cleaned by `sanitizeText`, which turns `<` and `>` into brackets: write it in words.
- `repoFromAddress` runs before `isRepoName`; a person pastes the page's address.

## Tests

`test/unit/team/*.test.ts` against `test/support/github-world.ts`, an in-memory GitHub (see `test/AGENTS.md`). The guard test is a table of commands, half of them to be let through.

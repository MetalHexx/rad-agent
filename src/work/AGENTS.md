# src/work

The pi-free logic of a team's work items, read live from GitHub: where one lives, what state it is in, who it waits for, and how it is saved, searched, submitted, revised, accepted and declined. No screen: `/work` and the agent's tools sit over it. The GitHub calls are in [src/github](../github/AGENTS.md); the team and its product owners are in [src/team](../team/AGENTS.md).

## Owns

- `id.ts`: the id `<yyyy-mm-dd>-<short-title>` and everything that follows from it: folder `work/<yyyy>/<id>/`, document `intent.md`, branch `work/<id>`. `intent.ts`: the document (facts between `---` lines, read with `src/team/fields.ts`). `facts.ts`: `partsOf`, what the top of a document holds that the title and the domains don't say.
- `state.ts`: `stateOf`, the one place that says where an item stands, who it is with (`peopleOf`), who counts as a product owner (`ownersOf`) and which pull request counts (`itemOf`, `pickPull`). `queries.ts`: the GraphQL (`Board`, `Item`, `Closed`, `Texts`) and the readers of its answers.
- `board.ts`, `item.ts`: what is waiting, and one item whole (`fetchItem`, `actionsFor`, `nextFor`). `history.ts`: what happened to it (`historyOf`, `findDeclineComment`): GitHub's commits, review requests and reviews folded into what people did, one small function per rule. `changes.ts`: `changesBetween`, the one comparison of two versions of a document. `save.ts`: `startWork`, `saveWork`. `decide.ts`: `submit`, `accept`, `requestChanges`, `decline`, `askToLook`. `find.ts`: `createFinder`.
- `awareness.ts`: the always-on tool and prompt text. `instructions.ts`: the four default instructions (`interview`, `intent`, `briefing`, `request-changes`) and what the agent is told when an item is handed over (`handOverText`), 1,200 characters at most each, and who it is talking to (`talkingTo`). `domains.ts`: product areas from the registry's local copy (read, never fetched) and the check of a save's domains.
- `view.ts`: `viewOf`, what the panel shows of an item to the person looking, as content for `src/tui-components/panel` (a type-only import). `view-history.ts`: its history, which only here joins a revision and the submission after it; the agent and `ItemDetail.history` keep both. `written.ts`: what people wrote as lines, and the reader of the list `numbered` writes.
- `words.ts`: every sentence and label about work items, one for each kind of history entry included (`didWords`). `agent-words.ts`: what is put together from them for the agent (`itemForAgent`, `foundWords`, `layersWords`, `openedForAgent`, `savedForAgent`). `instruction-words.ts`: the sentences about adding, changing and removing instructions, for the person and for the team's pull request. `text.ts`: the cleaners of text from GitHub: `titleWords`, `flat`, `cleanBlock`, `visibleDocument` (drawn as Markdown) and `writtenLines` (shown as they are) for the screen, `agentDocument` and `dataBlock` for the agent.

## Rules

- Import nothing from pi, not even types (`host-boundary.test.ts` checks the folder). Words are ASCII and live in the three words files; screen words are intent, work item, draft, submit, accept, request changes, needs revision, revise and decline, and branch, merge and pull request appear only beside a GitHub link. Actions, states, functions and the tool's names use the same words, because the agent repeats what it reads.
- `intent.ts` writes its facts with the registry's `yamlScalar` (`../registry/fragment.js`); a change to that escaping changes what lands in the shared repo, so change it with care.
- GitHub is the only store: nothing is cached except the finder's texts by blob id and its file list by tree id. A function reads the item again before it writes, and writes pinned to what it read (blob for a save, head for a review or merge).
- An id from GitHub is used only when `parseId` accepts it; a pull request counts only when `itemOf` says it is a work item's (same repo, a `work/<id>` branch, into the main branch).
- A GitHub failure throws `GitHubError` (the caller wraps it in `withGitHub`); a refusal that is part of the answer comes back as words. Steps that must not undo what came before go through `bestEffort` (`src/github`).
- The agent gets `agentDocument`/`dataBlock` (the document's own text, nothing but control and invisible characters removed), never `visibleDocument`, because it edits that text and saves it back. Nothing anyone wrote stands outside a data block, a title or a domain either. Only the lines of what changed since (`changesBetween`) are the visible ones, and they are there to read. A merge done on GitHub by someone who is not a product owner is worded with their name.
- Nothing the agent can read may be hidden from the person. A line at the top of a document counts as shown only when a field shows its whole value; `viewOf` shows any other as it is written, above the text. An entry of the team's own never gets the label of one of our fields. The other files a pull request changes in the item's folder are named too, because accepting takes them in.
- What the agent wrote and GitHub gets under the person's name is shown to them first, exactly as it is posted: one function makes the text for both (`askComment`, `changesToPost`, `reasonToPost`).
- What someone wrote is never a heading, a rule or a history entry of ours. Everything but the intent itself is shown moved in and without blank lines (`movedIn`, `asWritten`), never as Markdown; the history is always there and always last; and a list that was cut (`MAX_HISTORY_TEXT`) ends in a line that is no item, so its changes are not counted.
- A decision rests on what the person had on screen: the text, and with other files in the folder, of which only the names are known, the very commit (`sameAs`). A refusal because that changed (`changedMeanwhile`) comes with the item as it is now, because the words say the new version is below. With no item to show, it is `GONE`.
- `accept` merges only a pull request proven to touch just the item's folder (`straysOf`) on the head it pins.

## Pitfalls

- GitHub counts a ref's `associatedPullRequests` by the `name` it shows, which leaves `refPrefix` out, so any prefix past `refs/heads/` counts none, ever. The Board asks for `refs/heads/` with `query: "work/"`, which matches anywhere in a name, and `fetchWorkRefs` keeps only work items' branches. `requestedReviewer` is `{}` for a team; a deleted account is null (shown as someone).
- `requestedChanges`, `revised` and `before` are kept once an item is submitted again (state `waiting`); only `standing` and `requestedBy` say that a request for changes still stands. GitHub stops waiting for a reviewer who writes anything, a question too, so whether they were asked again is read from `asks`, not only from who is asked now.
- A reader may require only what every query that feeds it selects: the Board asks for a pull request's comment count and not its comments or commits, so `commentList` and `commits` are empty there.
- `reviewDecision` stays `CHANGES_REQUESTED` until the person who asked for changes approves, also in a repo that needs no approval, so an owner accepting after requesting changes approves first.
- A new pull request can list no files for a moment, and a merge just after one opens can answer 405: both are looked at again, never merged blind.
- A truncated blob has no usable text: the item is `unreadable` and only linked to.
- `Board.more` (and the finder's `of`) count open pull requests the limit left out and, at most, work branches it left out that cannot be an open one's, so branches kept after a decision and other branches with `work/` in their name can add to it.

## Tests

`test/unit/work/*.test.ts` against `test/support/github-world.ts` (see `test/AGENTS.md`); `harness.ts` sets up a team repo with two product owners and one other person, and `seed` puts items straight into it.

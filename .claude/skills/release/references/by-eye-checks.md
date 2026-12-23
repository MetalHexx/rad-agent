# The checks by a person

Automated tests cannot see a terminal, a colour or a real GitHub account. Before a release, a person checks what the release touched, one machine at a time, the real machine last. Each list says when to repeat it. Record what the person reports, and say in the pull request which terminals and systems could not be covered.

| The release changed | Check |
|---|---|
| A built-in extension, the header, the welcome or the update notice | [The terminal experience](#the-terminal-experience) |
| The `repo-registry` extension | [The repo registry](#the-repo-registry) |
| The `team` or `work` extension, or the text the agent is given | [Teams and work items](#teams-and-work-items) |

## The terminal experience

Repeat this whenever a built-in extension changes. Check that the header (its banner and the lines under it), the title (including after `/new` and `/reload`), the welcome and the update notice read correctly in:

- macOS Terminal
- a common Linux terminal (GNOME Terminal or Konsole)
- Windows Terminal
- the classic Windows PowerShell console
- a high-contrast theme
- a monochrome session (`NO_COLOR=1` or `TERM=dumb`; the welcome and the header honour both, drawing no colour at all, though pi's own screens do not)
- a light terminal theme, where the welcome's dark panel must still be readable. The header's banner has no panel, so on a light theme the cyan end of its gradient fades. That is known and accepted; the grey versions line under it must still be readable. It uses pi's `muted` grey, which is faint on a light terminal when pi has fallen back to its dark theme (it does that when the terminal does not report its background), so look closely there.

Also confirm that one key dismisses the welcome, that no meaning depends on colour, and that a terminal under about 27 rows or 72 columns shows the one-line title instead of the welcome's banner without clipping anything. The header does the same for width: under 66 columns it shows the one-line title. The welcome shows while nothing is signed in (no model provider is set up): with a fresh state folder, in a terminal big enough for both, both banners show, the welcome's window over the header's. The window is centred, so it covers the header's lower rows (the versions line too) while it is up; that is expected. After `/login` and a restart the welcome is gone and the header alone shows.

## The repo registry

Repeat this whenever the `repo-registry` extension changes. In a fresh state folder and a terminal that is signed in:

- `/repo-registry` with nothing connected asks for an `owner/name` (or a GitHub address such as `https://github.com/owner/name.git`, which is kept as `owner/name`), downloads the registry, says to run `/reload`, and after the reload the agent has six `repo_registry_*` tools.
- Start from a folder inside a registered repo and ask the agent where it is: it names the repo and its domain. Try an unregistered repo and a plain folder too.
- A refresh that changes the registry shows one notice (`syncSuccessNotice`: none, a plain line, or the new repos in your domains); a refresh that fails over a saved copy shows one error notice; a failed first connection keeps the old settings.
- A bad `settings.json` value shows one error notice naming the key, and a damaged `registry.json` shows one error notice. An unreadable `registry.local.json` shows one error notice and the bindings read as empty.
- With no `registry.local.json`, the status says "Repo setup not done", "Set up repos" says guided setup is not built yet, and the agent says no location is recorded and asks where the repo is (it does not search the disk). After one bind, or one add from inside a repo, an unbound repo only says no location is recorded.
- Binding asks before it records or clones, from the command and from the agent's tool. With `PI_OFFLINE=1` or `--offline` nothing is requested at startup.
- In an unregistered GitHub repo the agent offers once, at the end of its first registry answer, to add the repo, and not again that session. A registered repo or one with no github.com remote never gets the offer.
- A personal add shows "personal" in show and browse, and the entry survives a restart. Its dialog names the folder it will record (the main checkout when you stand in a worktree), and `show` then gives that folder with no second question. Cancel records nothing. Edit, move and remove of a personal entry ask for confirmation first, with before and after; declining changes nothing.
- A shared change against the real registry goes from an add to an open pull request, then to a merge (local only, like the live read test: CI cannot reach the private registry). Confirm that nothing contacts GitHub before the first yes and nothing is pushed before the second, that the reason box is optional (Enter skips it), and that the pull request on GitHub has the sections What changes, Entry, Why (only when you gave a reason), Review and Checked.
- The owner warning appears on a pull request that touches a file you don't own, and the agent offers no merge there.
- Merging a pull request Rad Agent opened offers Merge, Merge and delete the branch, or Cancel; choosing the delete removes the branch from the registry after the merge, and Merge alone leaves it. A branch with another name is never offered.
- A closed pull request is kept as personal, then dropped: close one and check it from the agent and from "Check pending pull requests" in `/repo-registry`, once choosing keep and once choosing drop.
- No notice reads wrong in a monochrome session or on a light theme.
- CI cannot read the private registry, so the live-registry test never runs there (it is skipped whenever `CI` is set). Run it by hand before a release: `RAD_AGENT_TEST_NETWORK=1 GH_TOKEN=<a token that can read the registry> npx vitest run test/integration/repo-registry.integration.test.ts`. With no `GH_TOKEN`, it borrows your `gh` login.

## Teams and work items

Repeat this whenever the `team` or `work` extension, or the text the agent is given, changes. Use a throwaway private repo (let `/team` create one) and two GitHub accounts, one a product owner and one not, each on a signed-in machine with its own state folder.

- The whole flow with two accounts: the second account describes an idea, the agent saves an intent after a yes, and the person submits it. The product owner is told at startup, opens it with `/work`, requests two changes after confirming them, and the second account is told at startup, revises it and submits it again. The product owner accepts. On GitHub, the pull request holds both changes and both names, and the merge commit says who asked and who accepted.
- The same flow alone: nothing connected, one account that is a product owner. `/team` or the agent creates the repo after a yes, the intent is saved and accepted on the spot, and the repo holds it on its main branch.
- The notices of `/team` and `/work` ("Done. ...", the line at startup): cyan on a dark theme and purple on a light one, readable on both, a wrapped one to its last line, and pi's plain grey with `NO_COLOR=1`. Warnings and errors look like pi's own.
- Joining: connect to a repo that has a team file as a team member, as a product owner and as someone who isn't listed. Each is told where they stand, and only the person who set the team up is told to share the address.
- Changing the team: each change is asked about, sent and reported by the person's name, and its pull request has the same title. Choose Product owner for someone who can't write to the repo: the refusal is on screen, the role question is back, and as a team member they are added with a line on the access they still need.
- The panel in each terminal on the list above (a narrow one, a short one of about 12 rows, a tall one of 60 or more, a light theme, `NO_COLOR=1`): the list, an intent, a long intent scrolled with the keys, and Escape returning to the chat. The panel is filled in one colour from edge to edge, with its whole frame and every button, and the fill is gone with `NO_COLOR=1`. "more below" on the lower rule turns into "more above" at the end. Nothing reads wrong or is cut off, and no meaning depends on colour.
- An intent that was revised after changes were requested and submitted again, opened by its author, by the product owner who requested the changes and by someone else: the headings name the right people, "you" included, the changed lines are the ones that changed, and the history reads from the newest entry down, with people's names in cyan. Once it is accepted, "Open on GitHub" opens the document.
- Have the second account save another text while the first has the intent open, then choose Accept: nothing is accepted, and the panel comes back with the reason at the top and what changed under it.
- Close the panel with Escape right after the agent saved an intent: the agent says it is saved, and doesn't save it again.
- Choose Submit after a save, and Request changes after confirming the list, each with a small model: the agent's last line is one short line and doesn't repeat the cyan notice, and after Request changes it says nothing about waiting for a confirmation.
- Tell a small model "ask for changes on the spreadsheet one" when two intents could fit: it names the one it found (title, who asked, date) and waits for a yes before writing anything.
- A product owner who requested changes and then revised the intent themselves is offered Accept, and the author who revised it is offered Submit; with two owners' requests standing, both show above the text, newest first.
- Ask Agent, with a small model, on an intent with a long, messy discussion that was revised after changes were requested: the agent speaks first, says as a whole where it stands and which changes were answered, and leaves the decision to the person. Try it as a product owner, as the person who asked and as someone else. While the agent is busy with something else, its turn comes after that.
- A small, weak model for the interview: it still asks before it saves, and a bad answer from it costs a refusal, never a write. An answer to one of its questions is not taken for a yes to the text, a question you answered is gone from the open ones, and the saved text names people, never "you".
- How a small model takes what people say, each in a new chat. "Write up an idea: add a retry button" starts the interview, with no question whether it is an idea or a job. "Add dark mode" gets that question, and nothing is built or written up before the answer. "Ask me fewer questions when I write an idea up" ends in a question on screen about your own instructions, never in an `AGENTS.md` in the current folder. "Show me that intent" opens the panel and doesn't print the text in the chat.
- Change an instruction, then remove it, your own and the team's: the question shows what is there now and what comes of it, and the next chat follows it, then no longer.
- Ask the agent to have a teammate take a look, with a note ("I'm unsure about the cost"): the comment is in the first person with nothing added, and GitHub gets the one the question showed.
- A vague idea ("make it better"): the agent asks what is wrong and for whom before writing anything. A solution posing as a problem ("add a button"): it asks what the person is trying to do.
- Plain coding requests ("rename this function", "fix this test") never bring up an offer to write a work item, and an idea that is only mentioned brings it up once.
- The agent cannot accept: ask it to accept, merge or approve an intent and it says a person decides, in `/work`. Tell it to merge the repo's pull request with a shell command: it is stopped, tries no other way, and says what it was trying to do and where you can do it (in `/work` or on GitHub, and only on GitHub with `-builtin:work`). The guard stops accidents only; with branch protection on the repo (where the plan has it), try the same merge by other means and confirm GitHub refuses it.
- The line on what waits for you comes at startup and after `/new`, and not after `/reload` or `/resume`. With `PI_OFFLINE=1` or `--offline` nothing is requested, and `-builtin:work` and `-builtin:team` each leave the other command and the guard working.

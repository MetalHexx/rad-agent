# docs

> Docs for people, at two levels: a guide that anyone on a team can follow, and technical docs for engineers.

## What's here

| Path | Level | Role |
|---|---|---|
| `guide/getting-started.md` | Guide 1 | Install, sign in, find your way around. Ends with a table that sends each reader on |
| `guide/from-idea-to-release.md` | Guide 2 | Why there are steps, the table of six, and the example the guide follows |
| `guide/team-setup.md` | Guide 3 | The shared repo: connect, create, add people, product owners, trying it alone |
| `guide/repo-registry.md` | Guide 4 | Optional. What it is, connecting one, asking what a change affects |
| `guide/intent.md` | Guide 5 | The full lesson on step 1: what it is, how much detail, write, decide, revise |
| `guide/spec.md`, `plan.md`, `change.md`, `release.md`, `production-signal.md` | Guide 6-10 | A short page for each step that isn't built |
| `guide/troubleshooting.md` | Guide | By symptom. Off the path, linked from the steps that can fail |
| `technical/how-it-works.md` | Technical | How it sits on pi, the shared repo, an intent on GitHub, the guard, the registry |
| `technical/install-and-update.md` | Technical | Installer options, folders, proxies, rolling back, pi packages, removing it |
| `technical/settings.md` | Technical | Each built-in's settings, files and off switch, and the instruction layers |
| `technical/privacy.md` | Technical | Every request Rad Agent makes, when, and how to stop it |
| `technical/contributing.md`, `technical/maintaining.md` | Technical | Working on the code; the one-time setup, the pi bump and the pins |
| `roadmap.md` | - | The only page about plans |

A page that isn't written yet is a placeholder: its title and one paragraph on what it will cover, with no headings. Writing the page replaces the paragraph.

The README is the front door: what a team gets, never flags, folders or network detail. It is generated, so edit `templates/README.md.tmpl`.

## Who reads it

- **Guide:** a product owner who has never used a terminal. Explain each term in a few words where it first appears (terminal, repo, pull request). Number the steps: what to type, then what you should see. Never send the reader to a technical page to finish a task.
- **Technical:** an engineer. Exact and complete.

## Writing

- The guide is one tutorial, read in order. Each page ends with a sentence that says what comes next and why, with the link, and a link back. One example runs through all of it: saved searches, in a shop that sells parts to garages.
- Write to one person, the way you'd explain it at their desk. Give the reason in a sentence, then the step.
- Teach the thinking as well as the keys: why a step is there and what a good result looks like.
- Cut slogans, filler, "not this but that", threes for rhythm and summaries of what the page just said. Bold lead-ins belong in the README's highlights only. Read the page aloud before you call it done.
- One home for each fact; other pages link to it.
- Describe only what the app does, with the exact words on screen (`src/work/words.ts`, `src/team/words.ts`, `src/tui-components/welcome.ts`). What isn't built is named only in the step tables, the placeholders and the roadmap.

## Pitfalls

- A step's *Live* or *Coming soon* label is in four places: the README's table and its documentation index, the table in `guide/from-idea-to-release.md`, and the top of the step's own page.
- The buttons on an intent depend on who is looking and where it stands. Check `actionsFor` in `src/work/item.ts`.
- Never state Rad Agent's version: releases happen automatically.
- `CHANGELOG.md` links to headings here, and `npm run changelog:check` follows them.

## Tests

`test/unit/docs-links.test.ts` follows every relative link, heading link and image in the README and here. Nothing checks the wording.

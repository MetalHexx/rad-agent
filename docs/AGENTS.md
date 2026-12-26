# docs

> Docs for people: a guide that teaches the AI-native SDLC by doing it, and technical docs for engineers.

Rad Agent is a team agentic environment for the AI-native SDLC, from a product owner's intent to production. Start every page from that. What works today is one part of it, never the whole story.

## What's here

| Path | Level | Role |
|---|---|---|
| `guide/ai-native-sdlc.md` | Guide 1 | Where the time goes, what changes, the six steps, and one feature through all of them. Nothing to install |
| `guide/getting-started.md` | Guide 2 | Install, sign in, get around |
| `guide/team-setup.md` | Guide 3 | The team's repo: connect, create, people, access, product owners, working alone |
| `guide/repo-registry.md` | Guide 4 | Optional. What it is, connecting one, asking what a change could reach |
| `guide/intent.md` | Guide 5 | Step 1 in full: how much detail, write, decide, revise |
| `guide/spec.md`, `plan.md`, `change.md`, `release.md`, `production-signal.md` | Guide 6-10 | A paragraph for each step that isn't built: what it starts from, what the agent prepares, who decides, what comes out |
| `guide/troubleshooting.md` | Guide | By symptom. Off the path, linked from the steps that can fail |
| `technical/how-it-works.md` | Technical | How it sits on pi, the team's repo, an intent on GitHub, the guard, the registry |
| `technical/install-and-update.md` | Technical | Installer options, folders, proxies, rolling back, pi packages, removing it |
| `technical/settings.md` | Technical | Each built-in's settings, files and off switch, and the instruction layers |
| `technical/privacy.md` | Technical | Every request Rad Agent makes, when, and how to stop it |
| `technical/contributing.md`, `technical/maintaining.md` | Technical | Working on the code; the one-time setup, the pi bump and the pins |
| `roadmap.md` | - | The only page about plans |

A page that isn't written yet is its title and one paragraph, with no headings. Writing the page replaces the paragraph.

The README is the front door: the mission, the lifecycle, then what works today. No flags, folders or network detail. It is generated, so edit `templates/README.md.tmpl`.

## Who reads it

- **Guide:** a product owner or engineer who knows how software gets delivered. SDLC, backlog, spec and release need no explaining. Terminal and GitHub steps do: number them, say what to type, then what they should see. Never send the reader to a technical page to finish a task.
- **Technical:** an engineer. Exact and complete.

## Writing

- Say what it is, the concrete problem, then what it does. No scene-setting, slogans, filler, "not this but that", threes for rhythm, or summaries of what the page just said. Read the page aloud before you call it done.
- Write to one person. Give the reason in a sentence, then the step.
- Show the thing: an excerpt of an intent beside one of a spec teaches more than two definitions.
- The guide is one tutorial, read in order. Each page ends with the next one and why it comes next. One example runs through all of it: saved searches, in a shop that sells parts to garages.
- One home for each fact; other pages link to it.
- Describe only what the app does, with the exact words on screen (`src/work/words.ts`, `src/team/words.ts`, `src/tui-components/welcome.ts`). Mark a step that isn't built wherever it appears.
- Name no other company's method as the source of this one.

## Pitfalls

- A step's *Live* or *Coming soon* label is in five places: the README's table and its documentation index, the table and the walk-through in `guide/ai-native-sdlc.md`, and the top of the step's own page. The README's opening says it in words too.
- The buttons on an intent depend on who is looking and where it stands. Check `actionsFor` in `src/work/item.ts`.
- Never state Rad Agent's version: releases happen automatically.
- `CHANGELOG.md` links to headings here, and `npm run changelog:check` follows them.

## Tests

`test/unit/docs-links.test.ts` follows every relative link, heading link and image in the README and here. Nothing checks the wording.

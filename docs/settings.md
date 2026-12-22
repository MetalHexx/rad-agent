# Settings

Each built-in extension keeps its own settings and data in its own folder, `~/.rad/builtin/<extension>/` (under `$RAD_AGENT_HOME` when you set it). The settings are the folder's `settings.json`. Write the file yourself, or let the extension's command write it.

- The file names `settings.schema.json` in its `$schema` line. The extension keeps that file current in the same folder, so an editor can complete and check your keys.
- Settings resolve key by key: your file first, then the built-in default. A key you leave out takes its default.
- Only your own file counts. A project folder never supplies settings, and neither does pi's `settings.json`.
- A value that does not fit falls back to its default, and you see one error notice at startup that names the key. A file that is not valid JSON is left as it is and every key takes its default.

Today `repo-registry` and `team` have settings; `work` has none, only instruction files of its own.

## repo-registry

Connects the agent to your repo registry: a GitHub repo that publishes a `registry.json` of your repos, grouped into domains under umbrellas. When it is connected, the agent knows where it stands, can browse and search the registry, and can bind a registry repo to a folder on your machine.

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `registry` | `owner/name` of a GitHub repo (an address typed at the `/repo-registry` prompt is reduced to this; here it must be `owner/name`) | not set | The repo that publishes your registry. Leave it out and the extension does nothing. |
| `syncSuccessNotice` | `off`, `updated`, `near` | `near` | What to show after the copy updates: nothing, a plain line, or the new repos in the domains of the repos you have bound. |
| `domainSiblingLimit` | whole number, 0 to 100 | `20` | How many repos from the same domain the agent is told about when you are in a registered repo. `0` lists none. |

A change to `settings.json` applies the next time Rad Agent starts or you run `/reload`.

### Files in the folder

- `registry.json`: your copy of the published registry, exactly as GitHub served it. It is replaced only by a copy that passes validation.
- `registry.sync.json`: which published commit the copy came from, when it was fetched, and how the last refresh went.
- `registry.local.json`: your bindings, which repo lives in which folder on this machine. Binding is always confirmed by you first. Adding the repo you are standing in records its folder in the same yes, and the dialog names the folder.
- `registry.personal.json`: your personal entries and any promotions that are waiting on a pull request. Deleting it deletes them.
- `source/`: Rad Agent's own clone of the registry, used only to prepare shared changes and never read for answers.
- `source.install.json`: records the dependencies installed in that clone.
- `source.scripts`: marks that the registry's own scripts may have run in the clone, so it is replaced the next time.
- `source.lock`: keeps two Rad Agent windows from preparing a shared change at once.

Delete `registry.json`, `registry.sync.json` or `registry.local.json` to start that part over. Delete `registry.personal.json` only when you want to lose your personal entries. `source/`, `source.install.json`, `source.scripts` and `source.lock` are all safe to delete while no shared change is in progress.

### Credentials

To read a registry repo you can access, the extension borrows a GitHub credential you already have, in this order: the `GH_TOKEN` or `GITHUB_TOKEN` environment variable, then the GitHub CLI (`gh auth token`), then your git credentials. Nothing is stored, and the token is sent only to `api.github.com`. Shared changes also use your git credentials for the clone and the push, and the borrowed token for the pull request calls.

### Connect

Run `/repo-registry` and give the registry's `owner/name`, or its GitHub address such as `https://github.com/owner/name` (only `owner/name` is kept). It downloads the registry, writes `settings.json`, and tells you to run `/reload`. The agent gets the registry's tools after the reload. Run `/repo-registry` again to see the status, refresh now, change the registry or bind a repo. Its "Set up repos" action only says that guided setup is not built yet. The status says "Repo setup not done" until the first repo is bound (or added from inside its own folder, which records the folder). When you have personal entries it also shows how many there are and how many are waiting on pull requests (and how many wait on a pull request in another registry), and how many are hidden because the shared registry already has the same name or GitHub repo. "Check pending pull requests" appears when any are pending.

At startup, in interactive and RPC sessions, the extension asks GitHub whether the published branch changed and downloads it when it did. `PI_OFFLINE=1` and `--offline` stop that.

### Turn it off

Add `-builtin:repo-registry` to the `extensions` list in pi's settings. The extension then loads nothing and makes no request. Removing `registry` from `settings.json` has the same effect for the agent but keeps the extension's command.

## team

Connects Rad Agent to the GitHub repo your team shares: who is on the team and who the product owners are. It adds no tool and no prompt text, so it costs no tokens.

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `repo` | `owner/name` of a GitHub repo | not set | The repo your team shares. Leave it out to work on your own. |

A change to `settings.json` applies the next time Rad Agent starts or you run `/reload`.

### /team

With nothing connected, `/team` asks whether your team already has a shared repo or wants one created, shows what it will put in the repo, and only writes after your yes. When the repo already has a team, it tells you whether you are on it and as what. Once connected, `/team` reads the team file from GitHub each time and lists the team: the repo, the team's name and each person with their role (twelve at most, then how many more). From the list you can add yourself or someone else, change roles, remove someone, open the team file on GitHub or connect a different repo.

Every change is named and shown as it is now and after, confirmed, and then opened as a pull request. A product owner is then asked whether to approve it now, which merges it, or to leave it for review. Anyone else is told which product owners can approve it. If the file changed on GitHub after you looked at it, nothing is changed and you see the new view. A person can only be made a product owner when their GitHub account exists and can write to the repo; until then you can add them as a team member. Being on the team gives nobody access to the repo: when you add someone who can't write to it yet, `/team` says so, with the link to the page on GitHub where you give it. When GitHub can't be reached, `/team` says so and shows nothing as if it were current; you can still connect a different repo.

### Files in the folder

- `settings.json`: the `repo` key. `/team` writes it when you connect.
- `seen.json`: what the last look at the repo said (which repo, who you are, whether you are a product owner, the main branch name). It is only used for wording and for the guard's branch name, never to decide what the repo allows. Safe to delete.

### Credentials

Like the repo registry, `/team` borrows a GitHub credential you already have, in this order: the `GH_TOKEN` or `GITHUB_TOKEN` environment variable, then the GitHub CLI (`gh auth token`), then your git credentials. It is borrowed for each call, stored nowhere, and sent only to `api.github.com`.

### Who can change the team file

Anyone with write access to the repo can open a change to `team/team.yml` through `/team`. The product owners listed in that file decide which changes are merged. That is a rule the tools follow, not a lock: GitHub itself only enforces it through branch protection on the main branch (required reviews, restricted merges), which private repos on GitHub's free plan don't have. Where you can, turn branch protection on.

### The guard

While a repo is connected, Rad Agent stops the agent's shell commands (`bash` and `powershell`) that would make a person's decision in the shared repo, such as merging its pull requests or pushing to its main branch. Nothing is run, and the agent is told not to look for another way but to tell you what it was trying to do, and that you can do it in `/work` or on GitHub. It looks at each command as written, including a `cd` before it, a variable or a command substitution, so it stops the ordinary ways, but it is a safety net for an agent that is trying to help, not a defence against one that is trying to get around it, and it does not see what a script file or another program does. Branch protection on GitHub is the stronger lock. If the guard itself fails, the command is let through.

### Turn it off

Add `-builtin:team` to the `extensions` list in pi's settings. `/team` and the guard are then gone and nothing else changes.

## work

The team's work: for the person who decides, `/work`; for everyone, an agent that can help write an idea up as a work item, find and show older ones, catch you up on one, and turn "this isn't right" into clear changes to request. It uses the repo that `team` connects, so there is nothing to set up, and it has no settings. Its folder, `<state>/builtin/work/`, holds only your own instructions for the agent (below).

### /work

`/work` connects a team repo first when none is connected (the same questions as `/team`). Then it reads GitHub and shows one list: what is waiting for you to decide, what else is open, "New Intent" to write one up with the agent, and a line to close it. Each line has the title, where it stands and how long ago it changed: "waiting for you" when you can decide it, otherwise who it waits for (a few names, then how many others), "needs revision", or "draft". It also says who asked for it, except on your own, where one that needs revision says who requested the changes. The list shows 20 lines at most and says how many more there are. When GitHub can't be reached, `/work` says so and shows no list.

Choosing an intent opens a panel. Its fields say where the intent stands, when it was started, who asked for it, when it last changed, its product areas, who requested changes, accepted or declined it, and how many comments it has. An entry your team keeps at the top of its intents, such as `tested_by: the QA team`, is a field too. Under them is one page that scrolls. It opens with what you need to know before you read: why the intent was declined, or which changes were requested and what changed since, with a rule under it. Then comes the text, and under a rule the history, newest first: who submitted, revised, commented and decided, when, and what they wrote. A part with nothing to say is left out. Up, Down, Page Up, Page Down, Home and End scroll it; Left, Right and Tab choose a button, Enter presses it and Escape closes the panel. Any line at the top of the file that no field shows in full, such as a comment or an entry that can't be read, is shown as it is written above the text, because the agent reads it too. In a short window the fields scroll with the page.

A product owner can accept the intent, request changes or decline it; the person whose draft it is can submit it. Once changes were requested and the text is revised, it can be submitted again with Submit; a product owner who is the only one who asked for changes, and whose own save is the latest, is offered Accept instead, since nobody is left to look again. Accepting asks one question, naming it. Declining asks why, then one question. Submitting asks none: it asks the product owners to look and says who was asked. Answering no returns to the panel. If the intent changed on GitHub while you were reading it, nothing is done: the panel comes back with the new version, says so at the top and lists what changed since you last looked. A reason you had typed goes back into the input box when it is empty. Someone who is not a product owner is never offered Accept, Request changes or Decline. "Open on GitHub" leaves the panel open and opens a page in your browser: the document of a draft or an accepted intent, and otherwise the pull request, where people talk about it. Where the terminal can't draw the panel (RPC), the same choices come as a list, with the same fields, the page cut at 4,000 characters and the link.

### The startup notice

At startup and when you start a new chat with `/new`, in interactive and RPC sessions, with a team connected, `work` asks GitHub once, in the background, whether intents wait for you or one of yours needs revision, and says so in one line. When nothing waits, or GitHub can't be reached, it says nothing. `PI_OFFLINE=1` and `--offline` stop the request. It also remembers who you are and whether you are a product owner, in `team`'s `seen.json`. The line never reaches the agent.

### The agent's side

Every request carries one small tool, `work_items`, and one short line of prompt text (under 100 tokens together). It adds nothing else until you start using work items: choosing "New Intent" in `/work`, opening an intent and choosing Ask Agent, Request changes or Revise, or the agent calling `work_items` after you raise an idea. Then a second tool, `work_item`, is added for the rest of the session. It is added once and never taken away, because adding a tool keeps the prompt cache on current Claude and OpenAI models (older ones lose it once). Ask the agent to write an idea up and it starts at once. Mention one and it offers, once. Say something that could be an idea or a job to build and it asks which first. It is told your GitHub name when that is known, so that what it writes can name you.

`work_item` can save an intent (opening it on screen with a line that says what is left to do, because saving submits nothing), read, show and find work items, request changes to one, ask a teammate to take a look, and read, change or remove the agent's instructions. Every write needs a screen. A draft is saved after you say in the chat that it reads right. It is a branch in the team repo, so anyone who can read that repo can read it there; it just isn't listed for them until you submit it from `/work`. Saving over someone else's intent, requesting changes, asking a teammate and changing instructions each ask you first, before they happen. The changes you request and the comment that asks a teammate to look are shown in that question as they will be posted under your name. It cannot accept, decline or submit: those are yours, in `/work`. Saving or requesting changes stops when the intent changed since the agent read it. When GitHub can't be reached the agent is told your text is still in the chat. Domains are checked against your repo registry's local copy when one is connected, and left out when none is.

Ask Agent, Request changes and Revise each hand the intent to the agent in your chat: its text, the changes that were requested, what changed since, and its history. With Ask Agent the agent speaks first, following the `briefing` instructions below: it catches you up in a few sentences on where the intent stands, what needs your judgment and what it would do next, then answers your questions. Nothing it says is posted to GitHub, and it decides nothing: a person does that, in `/work`. With Request changes you say what needs to change, and with Revise the agent starts from the changes that were requested, if any. In all three the intent goes to your own model provider, like the rest of the chat.

### The agent's instructions: three layers

For each topic (`interview`, `intent`, `briefing`, `request-changes`) the agent follows, in this order: the instructions that ship with Rad Agent, then your team's (`team/instructions/<topic>.md` in the team repo; with `replaces_default: true` at the top of the file it replaces the shipped ones), then your own (`<state>/builtin/work/instructions/<topic>.md`). Each added layer is 6,000 characters at most. Where yours and the team's disagree, the team's win, and no instruction changes who decides or lets a confirmation be skipped.

To change either, tell the agent: "ask me fewer questions when I write an idea up", or "make it a team instruction for intents that we always say who will test it". To take one away again: "remove my own instructions for the interview", or "remove the team's instructions for intents". That removes everything that was added for the topic, never what ships. Each time you are shown what is added, changed or removed, and asked. Your own file is changed after your yes; a change to the team's, a removal too, is opened as a pull request for the product owners, and a product owner can approve it on the spot, as in `/team`.

The team's file lives in the team repo and applies to everyone. This one, `team/instructions/intent.md`, adds to what ships:

```markdown
Write every intent as the problem, who has it and what better would look like.
Name the product area when one is clear.
```

Put `replaces_default: true` between two lines of dashes at the top of the file to replace what ships instead of adding to it.

Yours lives on your machine and applies only to you. This one, `<state>/builtin/work/instructions/interview.md`, asks the agent to keep to short questions:

```markdown
Ask one question at a time, and keep each to a line.
```

When a topic has both, the agent reads the shipped text (unless the team replaced it), then the team's, then yours, and where they disagree the team's wins. The agent reads them when it starts on work items, so a change applies from the next chat you start, and a change to the team's once a product owner has merged it.

### Turn it off

Add `-builtin:work` to the `extensions` list in pi's settings. `/work`, the agent's two tools and the startup notice are then gone and nothing else changes. The command guard stays, because `team` registers it too.

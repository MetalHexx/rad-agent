<!-- Generated from templates/README.md.tmpl by scripts/render.mjs. Edit the template, then run npm run render. -->

<div align="center">

<img src="assets/banner.png" alt="Rad Agent" width="640">

**A coding agent for your whole team. Agree on what to build before anyone builds it.**

[![CI](https://github.com/MetalHexx/rad-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MetalHexx/rad-agent/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/MetalHexx/rad-agent)](https://github.com/MetalHexx/rad-agent/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

Ideas get lost between people. Someone explains one in a chat, half of it reaches a ticket, and a week
later a third person asks why you're doing it at all. Rad Agent writes the idea down with you once,
puts it in front of the person who decides, and keeps the answer where the whole team can find it.

You talk to it in plain words, in a terminal window. If you've never used one, the
[guide](docs/guide/getting-started.md) starts there.

## Highlights

- **Say your idea, get a page people can read.** The agent asks you a few questions and writes the
  answers up as an *intent*: what you want and why, short enough to read in a minute.
- **See whose turn it is.** Type `/work` for a list of what is waiting for you and what else is open.
  When something needs you, a line tells you as you start.
- **Decide where you read it.** A product owner accepts an intent, asks for changes, or declines it
  and says why. When it comes back, they see which lines changed.
- **People make the decisions.** The agent can explain an intent and help you rewrite it. Submitting,
  accepting and declining are left to you.
- **Know what a change could reach.** Connect the list your team keeps of its code projects, and the
  agent can tell you which others to check before you change one.
- **Nothing new to run.** Your team's intents live in a GitHub repo you share. Rad Agent has no
  telemetry, and the [privacy page](docs/technical/privacy.md) lists everything it sends.

It is also a full coding agent, built on [pi](https://github.com/earendil-works/pi), so the engineers on
your team can use it to read, write and run code.

<p align="center">
<img src="assets/changelog/0.4.0-intent-panel.png" width="620" alt="An intent open in Rad Agent: its status and people, what the product owner asked to change, the text with its problem, outcome and open questions, its history, and buttons to revise it, ask the agent or decline it">
<br><em>An intent, with what the product owner asked for at the top and its history below.</em>
</p>

## From idea to release

An idea goes through six steps on its way to your customers. Each step answers one question and ends
when somebody says yes, so the next person starts from something already agreed. The first step works
today, and the other five are on the way.

| Step | The question it answers | Today |
|---|---|---|
| [Intent](docs/guide/intent.md) | What do we want, and why? | **Live** |
| [Spec](docs/guide/spec.md) | What exactly will we build? | Coming soon |
| [Plan](docs/guide/plan.md) | How will we build it? | Coming soon |
| [Change](docs/guide/change.md) | Does it work, and is it any good? | Coming soon |
| [Release](docs/guide/release.md) | Is it ready for customers? | Coming soon |
| [Production signal](docs/guide/production-signal.md) | How is it doing now that it's live? | Coming soon |

[From idea to release](docs/guide/from-idea-to-release.md) explains why the steps are there, and follows
one idea through all six.

## Install

On Windows, in PowerShell:

```powershell
irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
```

On macOS or Linux, in a terminal:

```sh
curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh
```

Then open a new terminal and type `rad-agent`. You sign in with GitHub Copilot, a Claude plan or an API
key. [Getting started](docs/guide/getting-started.md) takes you through all of it, one step at a time.

## Documentation

**The guide** is a tutorial. Read it in order and you'll have taken an idea to a decision by the end, on
your own or with your team. You don't need to be technical.

| | Page | What you'll do there |
|---|---|---|
| 1 | [Getting started](docs/guide/getting-started.md) | Install Rad Agent, sign in and find your way around |
| 2 | [From idea to release](docs/guide/from-idea-to-release.md) | See why there are steps, what each is for and who decides |
| 3 | [Setting up a team](docs/guide/team-setup.md) | Connect the place your team shares, or make one to practise in |
| 4 | [The repo registry](docs/guide/repo-registry.md) | Optional: show the agent your team's code projects |
| 5 | [Intent](docs/guide/intent.md) | Write an idea down, decide on one, revise one |
| 6-10 | [Spec](docs/guide/spec.md), [Plan](docs/guide/plan.md), [Change](docs/guide/change.md), [Release](docs/guide/release.md), [Production signal](docs/guide/production-signal.md) | Coming soon: read what each step is for |
| | [Troubleshooting](docs/guide/troubleshooting.md) | Look up what you see, and what to do about it |

**The technical docs** are for engineers.

| Page | What it covers |
|---|---|
| [How it works](docs/technical/how-it-works.md) | How Rad Agent sits on pi, where intents live, and what the agent is stopped from doing |
| [Install and update](docs/technical/install-and-update.md) | Installer options, proxies, rolling back, pi packages, removing it |
| [Settings](docs/technical/settings.md) | Each built-in's settings and files, and how a team changes the agent's instructions |
| [Privacy](docs/technical/privacy.md) | Everything Rad Agent sends, when, and how to stop it |
| [Contributing](docs/technical/contributing.md) | Setting up, the checks, and how changes are made |
| [Maintaining](docs/technical/maintaining.md) | The repository's one-time setup, automatic pi updates, and the pins |

## Roadmap

What is live, what is next and what is being considered: [roadmap](docs/roadmap.md). What each release
brought is in the [changelog](CHANGELOG.md).

## Contributing

Found a problem, or have an idea? [Open an issue](https://github.com/MetalHexx/rad-agent/issues). To work on the
code, start with [contributing](docs/technical/contributing.md).

## License

[MIT](LICENSE)

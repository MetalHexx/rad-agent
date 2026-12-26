<!-- Generated from templates/README.md.tmpl by scripts/render.mjs. Edit the template, then run npm run render. -->

<div align="center">

<img src="assets/banner.png" alt="Rad Agent" width="640">

**A team agentic environment for the AI-native SDLC.**

[![CI](https://github.com/MetalHexx/rad-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MetalHexx/rad-agent/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/MetalHexx/rad-agent)](https://github.com/MetalHexx/rad-agent/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

Coding agents made writing software fast. The rest of the lifecycle hasn't caught up: a feature that
takes an afternoon to build can still wait weeks to be agreed, specified, reviewed and released.

Rad Agent is for the whole lifecycle, from a product owner's intent to production. At each step an agent
prepares the work and the person responsible decides. What they accept is kept in git, and the next step
starts from it. What you learn in production comes back as a new intent.

It's being built a step at a time. Intent works today, along with a repo registry that shows agents how
your code fits together, on top of a full coding agent. Spec and plan are the next steps to be built.

## The lifecycle

```
┌──> Intent ──> Spec ──> Plan ──> Change ──> Release ──> Production signal ──┐
│                                                                            │
└────────────── what you learn in production is a new intent <───────────────┘
```

| Step | What it settles | Who decides | Today |
|---|---|---|---|
| [Intent](docs/guide/intent.md) | What you want, and why | Product owner | **Live** |
| [Spec](docs/guide/spec.md) | What exactly will be built | Product owner | Coming soon |
| [Plan](docs/guide/plan.md) | How it will be built, and in which repos | Engineer | Coming soon |
| [Change](docs/guide/change.md) | Whether the code does the job and is fit to ship | Reviewer | Coming soon |
| [Release](docs/guide/release.md) | Whether it's ready for customers | Release manager | Coming soon |
| [Production signal](docs/guide/production-signal.md) | What needs doing now that it's live | On-call | Coming soon |

A team spreads these roles out, and one person can hold them all.
[The AI-native SDLC](docs/guide/ai-native-sdlc.md) follows one feature through all six steps.

## What works today

- **Write an intent with an agent.** Describe what you want. It asks about the problem, who it affects
  and the limits, then writes it up for you to correct.
- **Decide in one place.** `/work` lists what's waiting for you. A product owner accepts an intent,
  requests changes, or declines it with a reason. When a revised one comes back, it shows what changed.
- **People hold the decisions.** The agent drafts, explains and revises. Its tools can't submit, accept
  or decline.
- **Keep the record in git.** Who asked, what changed and who decided, in a GitHub repo your team owns.
  There's no new service to run.
- **Give agents the bigger picture.** Connect your team's repo registry, and the agent knows which repo
  it's in, what's around it, and what a change could reach.
- **Work your team's way.** Set your own instructions for how intents are written, for the whole team or
  just for you.
- **Code with it.** Underneath is [pi](https://github.com/earendil-works/pi), a full coding agent, and
  standard pi packages work in it.

<p align="center">
<img src="assets/changelog/0.4.0-intent-panel.png" width="620" alt="An intent open in Rad Agent: its status and people, what the product owner asked to change, the text with its problem, outcome and open questions, its history, and buttons to revise it, ask the agent or decline it">
<br><em>An intent that needs revision: what the product owner asked for, the text, and its history.</em>
</p>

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
key. [Getting started](docs/guide/getting-started.md) goes through it one step at a time.

Rad Agent has no telemetry. [Privacy](docs/technical/privacy.md) covers what it sends, and when.

## Documentation

**The guide** is a tutorial. Read it in order, and by the end you'll have taken an intent from an idea to a
decision, on your own or with your team.

| | Page | What it covers |
|---|---|---|
| 1 | [The AI-native SDLC](docs/guide/ai-native-sdlc.md) | What changes, the six steps, and one feature followed through all of them |
| 2 | [Getting started](docs/guide/getting-started.md) | Installing, signing in and finding your way around |
| 3 | [Setting up a team](docs/guide/team-setup.md) | The repo your team shares, its people and its product owners |
| 4 | [The repo registry](docs/guide/repo-registry.md) | Optional: showing agents how your team's repos fit together |
| 5 | [Intent](docs/guide/intent.md) | Writing one, deciding on one, and revising one |
| 6-10 | [Spec](docs/guide/spec.md), [Plan](docs/guide/plan.md), [Change](docs/guide/change.md), [Release](docs/guide/release.md), [Production signal](docs/guide/production-signal.md) | Coming soon: what each step is for |
| | [Troubleshooting](docs/guide/troubleshooting.md) | What you see, and what to do about it |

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

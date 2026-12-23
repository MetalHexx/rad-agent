# Changelog

Changes to Rad Agent that you notice, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.
How to write an entry is in [docs/maintaining.md](docs/maintaining.md#writing-the-changelog).

## [Unreleased]

**From a half-formed idea to a decision your team can see.**

Ideas get lost in chat threads. Now you tell the agent your idea and it helps you write it up as an intent:
the problem, who has it, what better looks like. Your product owners accept it, ask for changes or decline it
without leaving Rad Agent, and GitHub keeps the record of who asked, who looked and who decided. It all lives
in one shared repo, with no new service to run.

<p align="center">
<img src="assets/changelog/0.4.0-intent-panel.png" width="720" alt="An intent in the /work panel: its status and people, what the product owner asked to change, the write-up with problem, outcome and open questions, the history, and buttons to revise, ask the agent or decline">
<br><em>An intent in <code>/work</code>: where it stands, what was asked, the write-up and its history.</em>
</p>

### Added

#### Write it up

- **Your idea, written up with you:** tell the agent, and it asks what a good write-up needs.
- **Nothing is saved without your yes,** and nothing is submitted until you submit it.
- **Your team's way of writing:** give the agent instructions for the whole team, or just for you.

#### Decide in one place

- **`/work`:** one list of what waits for you, with the full history of every intent.
- **Accept, request changes or decline:** each after one question, and a decline also asks why.
- **See what changed since you asked:** a revision shows what moved, line by line.
- **Revise with the agent:** it walks you through what was asked and changes only what you say.
- **Ask Agent:** a short catch-up on where an intent stands and what needs your call.
- **A heads-up at startup** when something waits for you or needs your revision.

<p align="center">
<img src="assets/changelog/0.4.0-what-changed.png" width="720" alt="What the product owner asked the author to change, and below it the lines that were removed and added since">
<br><em>What was asked, and exactly what changed since.</em>
</p>

#### Set up your team

- **`/team`:** connect your team's GitHub repo, or create a private one. A team file says who decides.
- **The agent can't decide for you:** no accepting, declining or submitting, and its merges are blocked.

**Get started:** type `/team` to connect your team's repo, then tell the agent an idea. Everyone needs write access to it.
[Teams and work items](README.md#teams-and-work-items) | [Settings](docs/settings.md#work)

## [0.3.0] - 2026-12-15

**Add to your repo registry from the chat, not just read it.**

Until now the agent could read your registry but not change it. Now it can add to it: privately on your machine,
or for the whole team through a pull request that you approve, after the registry's own checks have run.
A new repo gets registered the moment you meet it.

### Added

- **Personal entries:** add, change, move or remove repos and domains just for you. They stay on your machine.
- **Add the repo you're in:** one yes records it and its folder. The agent offers when it doesn't know a repo.
- **Shared changes as pull requests:** you approve first, and the registry's checks run before the push.
- **Knows who owns what:** warns when you don't own the files a change touches, offers to merge when you do.
- **Pending changes tracked:** entries waiting on a pull request show as pending; a closed one asks keep or drop.

**Get started:** type `/repo-registry`, then ask the agent to add the repo you're in. Shared changes need git set up
with your name and email, push access to the registry and a GitHub sign-in.
[Repo registry](README.md#repo-registry)

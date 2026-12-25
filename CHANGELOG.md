# Changelog

Changes to Rad Agent that you notice, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.
How to write an entry is in the [release skill](.claude/skills/release/references/changelog.md).

## [Unreleased]

## [0.4.0] - 2026-12-23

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
[Intent](docs/guide/intent.md) | [Setting up a team](docs/guide/team-setup.md) | [Settings](docs/technical/settings.md#work)

## [0.3.0] - 2026-12-15

**A map of your repos that stays current as you work.**

Your agent knows the repo it's standing in. The registry shows it the world around it: which repos exist, how
they're grouped, and what a change might reach. Now you can keep that map current without leaving the chat, and
share what you add with your team through a pull request they can review.

### Added

- **Add the repo you're in:** one yes puts it on the map and records where it lives on your machine.
- **Keep your own notes on the map:** add, change, move or remove repos and domains. They stay on your machine.
- **Share a change with your team:** a pull request you approve, after the registry's own checks.
- **Know who has to look:** warns when you don't own the files a change touches, offers to merge when you do.
- **Nothing falls through:** entries waiting on a pull request show as pending; a closed one asks keep or drop.

**Get started:** with a registry connected, ask the agent to add the repo you're in. Shared changes need git set up
with your name and email, push access to the registry and a GitHub sign-in.
[Repo registry](docs/guide/repo-registry.md)

## [0.2.0] - 2026-12-08

**Your agent can see the world around the repo it's in.**

A coding agent normally knows one repo: the one it's standing in. Connect the repo registry your team keeps on
GitHub and it knows the rest of the picture too: what each repo is for, how your team groups them, who owns them,
and which ones a change could reach. You get to the right repos, and the right places to change, sooner, and you
know what to check before something breaks.

### Added

#### See the whole picture

- **It knows where it stands:** in a registered repo, its domain, the repos beside it and the umbrella above.
- **Find your way around:** browse umbrellas, domains and repos, or search by part of a name or description.
- **Look up any repo:** what it's for, who owns it, its default branch, and whether it's on your machine.
- **Works across checkouts:** it recognises a git worktree, and a folder that holds several registered repos.

#### Know before you change it

- **Know what a change might break:** groups that say they use a repo, then its domain and neighbours to check.
- **Bring repos to your machine:** the agent offers to clone one or record where it is, after your yes.

#### Work as a team

- **One registry for the team:** it lives on GitHub, refreshes at startup, and says when it may be out of date.
- **Hear what's new near you:** after a refresh, a line names new repos in the domains you've bound.
- **Safe by design:** registry text is data, not instructions, and your GitHub sign-in is never stored.
- **Light on your tokens:** a bigger registry doesn't make each chat bigger.

**Get started:** if your team keeps a repo registry on GitHub, type `/repo-registry`, give its `owner/name`, then `/reload`.
You need a GitHub sign-in that can read it. [Repo registry](docs/guide/repo-registry.md) | [Settings](docs/technical/settings.md#repo-registry)

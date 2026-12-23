# Changelog

Changes to Rad Agent that you notice, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.

## [Unreleased]

### Added

- **A shared repo for your team:** `/team` connects the GitHub repo your team shares, or creates a private
  one after your yes. Its team file says who is on the team and who the product owners are, and changing it
  is a pull request. Everyone needs write access to the repo
  ([team](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#team)).
- **Write up an idea with the agent:** the agent offers, once, to turn your idea into an intent, a short
  document of what is wanted and why. It asks questions, and saves the intent to a branch of the shared repo
  only after you say yes
  ([the agent's side](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#the-agents-side)).
- **`/work`, one list for your team's intents:** what waits for you, what else is open, and "New Intent".
  Opening one shows where it stands, who asked, what changed since and its whole history
  ([work](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#work)).
- **Product owners decide in `/work`:** accept (which merges it), request changes or decline with a reason,
  each after one question. A product owner's own intent is accepted on the spot. GitHub keeps who asked,
  who looked and who accepted
  ([teams and work items](https://github.com/MetalHexx/rad-agent/blob/main/README.md#teams-and-work-items)).
- **Revise and submit again:** when changes are requested, the author is told at startup. The agent shows
  what was asked for and works through it with them, and a text that was already revised stays as it is.
  When two product owners ask for changes, both requests show above the text
  ([work](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#work)).
- **Ask Agent:** open an intent and the agent speaks first, with where it stands, what needs your judgment
  and a suggested next step. It only recommends; a person decides
  ([the agent's side](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#the-agents-side)).
- **A line at startup** when something waits for you or one of your intents needs revision, and again after
  `/new` ([the startup notice](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#the-startup-notice)).
- **Tell the agent how your team writes ideas up:** its instructions come in three layers, Rad Agent's, your
  team's (kept in the team repo) and your own. Change them by asking the agent, which shows what changes first
  ([three layers](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#the-agents-instructions-three-layers)).
- **The agent can't make your decisions:** it can't accept, decline or submit an intent, and while a repo is
  connected Rad Agent stops its shell commands that would merge the shared repo's pull requests or push to
  its main branch. That is a safety net, not a lock: turn on branch protection where your plan has it
  ([the guard](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#the-guard)).

## [0.3.0] - 2026-12-15

### Added

- **Your own repos in the registry:** ask the agent to add, change, move or remove a repo or domain for you
  alone. It asks first, the entry stays on your machine, and it is marked "personal" wherever it shows
  ([repo registry](https://github.com/MetalHexx/rad-agent/blob/main/README.md#repo-registry)).
- **Add the repo you are standing in:** adding from inside a repo records its folder in the same yes. In a
  GitHub repo the registry doesn't know, the agent offers once a session to add it, and always asks first
  ([repo registry](https://github.com/MetalHexx/rad-agent/blob/main/README.md#repo-registry)).
- **Change your team's registry with a pull request:** a change to the shared registry becomes a pull request
  that you approve before anything is pushed. It asks for an optional reason, and the pull request says what
  changes, why, who reviews it and what was checked. It needs git with a name and email set, git credentials
  that can push to the registry, and a GitHub sign-in
  ([repo registry](https://github.com/MetalHexx/rad-agent/blob/main/README.md#repo-registry)).
- **A warning when you don't own the files, and an offer to merge when you do:** the agent warns when a
  change touches files you don't own. When you do own them and the checks have passed, it offers to merge,
  with a yes of its own, and can delete the branch after
  ([repo registry](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#repo-registry)).
- **Changes that wait on a pull request are tracked:** an entry waiting on a pull request shows as pending
  and steps aside once the shared registry has it. If the pull request is closed instead, you choose to keep
  the entry as personal or drop it. `/repo-registry` shows how many are waiting
  ([repo registry](https://github.com/MetalHexx/rad-agent/blob/main/docs/settings.md#repo-registry)).

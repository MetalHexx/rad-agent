# Settings

Each built-in extension keeps its own settings and data in its own folder, `~/.rad/builtin/<extension>/` (under `$RAD_AGENT_HOME` when you set it). The settings are the folder's `settings.json`. Write the file yourself, or let the extension's command write it.

- The file names `settings.schema.json` in its `$schema` line. The extension keeps that file current in the same folder, so an editor can complete and check your keys.
- Settings resolve key by key: your file first, then the built-in default. A key you leave out takes its default.
- Only your own file counts. A project folder never supplies settings, and neither does pi's `settings.json`.
- A value that does not fit falls back to its default, and you see one error notice at startup that names the key. A file that is not valid JSON is left as it is and every key takes its default.

Today only `repo-registry` has settings.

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

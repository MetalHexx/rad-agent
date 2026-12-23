# Rad Agent

<!-- Generated from templates/README.md.tmpl by scripts/render.mjs. Edit the template, then run npm run render. -->

<p align="center">
  <img src="assets/banner.png" alt="The Rad Agent banner" width="640">
</p>

## What Rad Agent is

Rad Agent is a coding agent for the whole team, built on the [pi coding agent](https://github.com/earendil-works/pi). It runs pi's terminal interface under its own name, on a pinned version of pi. It keeps its settings and data in its own folder, `~/.rad` (set `RAD_AGENT_HOME` to move it). It never touches a personal `~/.pi`, so your own pi setup stays as it is.

## Install

macOS and Linux, in a terminal:

```sh
curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh
```

Windows, in PowerShell 5.1 or newer:

```powershell
irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
```

The installer checks your system, finds the latest release, downloads it, and checks the download against its published SHA-256. Only then does it install the release, keep the version you had before for rollback, point `rad-agent` at the new one, and add the launcher folder to your PATH. Nothing is installed from a download that fails the check.

Where it installs:

- **macOS and Linux:** the program goes in `~/.local/share/rad-agent` (or `$XDG_DATA_HOME/rad-agent` when that is set), and the `rad-agent` launcher goes in `~/.local/bin`. The installer adds that folder to your PATH through your shell profile.
- **Windows:** everything goes in `%LOCALAPPDATA%\rad-agent`, and the launcher is in `%LOCALAPPDATA%\rad-agent\bin`, which the installer adds to your user PATH.

On Linux, the build needs a glibc distribution with `libatomic` (apt: `libatomic1`, dnf: `libatomic`). The installer checks that the bundled Node starts and stops with a message if it does not.

Open a new terminal after installing so the PATH change takes effect. If you cannot yet, run the launcher by its full path: `~/.local/bin/rad-agent` on macOS and Linux, or `%LOCALAPPDATA%\rad-agent\bin\rad-agent.cmd` on Windows.

To install a specific version, pass it to the installer:

```sh
curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh -s -- --version 0.1.0
```

```powershell
$env:RAD_AGENT_VERSION = '0.1.0'; irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
```

Installer options:

- **macOS and Linux (`install.sh`):** `--version <v>`, `--force` (reinstall even if that version is present), `--yes` (accept the PATH edit without asking), `--no-modify-path`, `--no-start`. The folders can be set with `RAD_AGENT_INSTALL_DIR` and `RAD_AGENT_BIN_DIR`, and `RAD_AGENT_NO_MODIFY_PATH=1` and `RAD_AGENT_NO_START=1` do what the flags do.
- **Windows (`install.ps1`):** `-Version <v>`, `-Force`, `-NoModifyPath`, `-NoStart`, and `-InstallGit Ask|Yes|No` (see the Git section). The folder can be set with `RAD_AGENT_INSTALL_DIR`, and `RAD_AGENT_INSTALL_GIT` sets the Git choice.
- **Both:** `RAD_AGENT_RELEASE_BASE_URL` changes where releases are downloaded from. It should be an `https://` address; plain `http://` is accepted only for local testing.

## Windows needs Git for Windows

On Windows, Rad Agent runs its shell commands through Git Bash, which comes with [Git for Windows](https://gitforwindows.org/). pi's shell tool relies on it, so without Git Bash, agent shell commands may fail.

The PowerShell installer checks for Git Bash as its last step. If it is missing, the installer offers to install Git for Windows now, with no admin rights needed, into `%LOCALAPPDATA%\rad-agent\git`. It downloads the portable build from the Git for Windows releases and checks its checksum. Answer Y to accept (the default). `-InstallGit Yes` installs without asking, and `-InstallGit No` skips the step.

If you skip it, install Git yourself:

```powershell
winget install --id Git.Git -e --source winget
```

Until Git Bash is found, Rad Agent shows a warning each time it starts on Windows. The warning goes away once Git Bash is installed.

## Sign in

Until a model provider is set up, a welcome screen explains the options when Rad Agent starts. Any key dismisses it. To sign in, type `/login` and pick a provider. There are three ways, and each is billed differently:

- **GitHub Copilot** (`/login github-copilot`): draws on your Copilot plan's allowances.
- **Claude Pro or Max** (`/login anthropic`): choose the Claude subscription sign-in. In third-party tools like Rad Agent, it is billed per token as extra usage, not from your plan's limits. pi warns about this as well.
- **An API key** (`/login`, then pick the provider): paste the key. It is billed to that key.

## Repo registry

If your team keeps a repo registry on GitHub, type `/repo-registry` and give its `owner/name`, or its GitHub address. Rad Agent downloads it, and after a `/reload` the agent knows which repo it is in, what the repo's domain holds, and what a change may affect. It offers to clone or bind a repo you do not have yet, and always asks you first. The agent can add and change personal entries that stay on this machine, and an add from inside a repo records that folder as where the repo lives, in the same yes; it offers once a session to add a repo it can't find, and asks you first every time. A change to the shared registry becomes a pull request to your team's registry that you approve before anything is pushed; it asks you for an optional reason, and the pull request says what changes, why, who reviews it and what was checked. The agent warns you when you don't own the files a change touches, and offers to merge when you do and the checks have passed. Shared changes need git, a git identity (`user.name` and `user.email`), git credentials that can push to the registry, and a GitHub sign-in. Settings are in [docs/settings.md](docs/settings.md).

## Teams and work items

A work item is an idea your team writes down so it can be looked at and decided on: an intent, a short document saying what is wanted and why. It lives in your team's shared GitHub repo, on a branch of its own, and goes through a pull request, so GitHub keeps who asked, who looked, what was said and who accepted it. Nothing is kept anywhere else.

Type `/team` to connect the repo your team shares, or to have one created for you after your yes. It lists who is on the team and their roles, and lets you add, remove and change people through pull requests. Type `/work` to see what is waiting for you and to open an intent. When you raise an idea in the chat, the agent can offer, once, to write it up with you; it asks questions, saves the intent once you say yes to saving it, and you can submit it to the product owners from the panel.

A product owner can accept an intent, request changes to it, or decline it with a reason, each after one question that names it. At startup and in a new chat, one line tells a product owner what is waiting and tells anyone whose intent needs revision. The agent can help read an intent, put the changes in words and revise it, but it can't accept, decline or submit an intent: those are yours, in `/work`, and its tool has no way to answer a question for you. While a repo is connected, Rad Agent also stops the agent's shell commands that would merge the shared repo's pull requests or push to its main branch. That guard stops accidents; it cannot stop every deliberate workaround, and GitHub's branch protection, where your plan has it, is the stronger lock.

Everyone on the team needs a GitHub account with write access to the shared repo, and a GitHub sign-in Rad Agent can borrow (see Privacy). Settings, and how a team and a person change the agent's instructions, are in [docs/settings.md](docs/settings.md).

## Update and roll back

- `rad-agent update` installs the latest release.
- `rad-agent update <version>` installs a specific release, newer or older. This is how you roll back, for example `rad-agent update 0.1.0`.
- `--force` reinstalls even when the version is already present. Add it to either form, for example `rad-agent update --force`.
- `rad-agent update --all` also updates the pi packages you have installed.

When a newer release exists, an interactive launch shows a one-line notice. The check runs about once a day and stays silent when you are offline. To turn it off, set `RAD_AGENT_NO_UPDATE_CHECK=1`.

An update moves Rad Agent and the pi it bundles together, because each release pins its own pi version. Your state in `~/.rad`, including your settings, sessions and packages, is kept. The previous version stays on disk after an update, so you can roll back to it. Restart Rad Agent after an update to use the new version.

`rad-agent update` honours `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and pi's `httpProxy` setting. If an update cannot get through, re-running the installer with `--version` (or `-Version` on Windows) is an equivalent fallback.

To see which versions you have, look at the header at the top of the terminal. It shows Rad Agent's version and the pinned pi version. `rad-agent --version` is pi's own flag, so it prints the **pi** version, as it does in standard pi.

## pi packages

pi can add packages with extra tools, prompts and settings. Manage them with pi's commands:

```sh
rad-agent install npm:<package>
rad-agent install git:<repository>
rad-agent install <local-path>
rad-agent list
rad-agent update <source>
rad-agent remove <source>
```

A `git:` source needs git installed on your machine. `rad-agent update` on its own updates Rad Agent. To update a package, give its source.

Installing a package means trusting its author, because packages run with your permissions. Only install packages from authors you trust. pi's project-trust prompts still apply.

## Remove

On macOS and Linux, delete the program and the launcher:

```sh
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/rad-agent" "$HOME/.local/bin/rad-agent"
```

Then remove the line `# added by the Rad Agent installer` and the PATH line after it from your shell profile (`~/.zshrc`, `~/.bashrc`, `~/.bash_profile`, `~/.profile` or `~/.config/fish/config.fish`). If you set `RAD_AGENT_INSTALL_DIR` or `RAD_AGENT_BIN_DIR`, remove those folders instead.

On Windows, delete the program, then remove its PATH entry:

```powershell
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\rad-agent"
```

Open your user environment variables, select `Path`, and remove the entry that ends in `\rad-agent\bin`.

Both removals keep your settings and data in `~/.rad` (`%USERPROFILE%\.rad` on Windows). Delete that folder too only if you want them gone.

## Privacy

Rad Agent has no telemetry. It sends no usage data or analytics anywhere. When it starts, Rad Agent checks GitHub for a new release at most once a day, and pi refreshes its model catalog from pi.dev and checks your installed pi packages for updates. Setting `PI_OFFLINE=1` stops all of these automatic requests at launch. Setting `RAD_AGENT_NO_UPDATE_CHECK=1` stops only the Rad Agent release check. When a repo registry is connected, Rad Agent also asks GitHub at startup (in interactive and RPC sessions) whether the registry's published branch changed, and downloads it when it did, using GitHub credentials you already have (`GH_TOKEN`, the GitHub CLI or your git credentials); nothing is stored. `PI_OFFLINE=1` and `--offline` stop this too. When a team repo is connected, Rad Agent also asks that repo on GitHub once at startup and once for each new chat you start with `/new` (in interactive and RPC sessions) what waits for you, with the same borrowed sign-in; `PI_OFFLINE=1` and `--offline` stop this too. Updates, pi package installs and your model providers add network traffic only when you use them.

Registry writes contact GitHub (clone, fetch and push with your git credentials; push access, your login, team membership, and opening, checking and merging a pull request, and deleting the branch it made after a merge you chose to clean up, with your GitHub sign-in) and npm's registry (the registry's own dependencies). They happen only when you ask for a write or accept an offer, and never at startup or in the background. For a shared change, the registry's own scripts run on your machine, with no GitHub token in their environment. `PI_OFFLINE=1` stops the startup requests, not a write you ask for.

Team and work item requests go to the shared repo on GitHub, with your GitHub sign-in, and only when you use `/team` or `/work` or ask the agent to: reading the team and its work items, and, after your yes, a new repo, a team file change, and, once you've agreed to it in the chat, a saved intent (a branch and a commit); then a pull request when you submit it, and a review, merge, comment or close when you decide. Choosing Ask Agent, Request changes or Revise in `/work` gives the intent to the agent, so it goes to your own model provider like the rest of the chat. Nothing else is sent anywhere.

pi searches files with ripgrep (`rg`) and fd. Every Rad Agent release carries both, in the build's `tools` folder next to Node, with their licences in `tools/licenses`. They are pinned and checksummed like the rest of the release, and pi finds them there, so nothing is downloaded for them on first launch. If you already have `rg` or `fd` on your PATH, yours are used instead.

## Contributing and maintaining

From a clone of the repository, with Node 22.19 or newer, run `npm ci` and then:

- `npm run build`: compile the TypeScript.
- `npm run typecheck`: check the types without emitting files.
- `npm test`: run the unit tests. `npm run test:integration` and `npm run test:e2e` run the other suites.
- `npm run package`: build the release.
- `npm run render`: regenerate `README.md`, `install.sh` and `install.ps1` from their `templates/` files. `npm run render:check` fails when they are out of date, so edit the templates, not the generated files.
- Working with an AI coding agent? [AGENTS.md](AGENTS.md) maps the repo, and the skills in `.claude/skills/` cover trying a change by hand and the terminal UI.

For the pi bump automation and the one-time repository setup, see [docs/maintaining.md](docs/maintaining.md). Releases follow the [release skill](.claude/skills/release/SKILL.md).

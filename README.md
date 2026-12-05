# Rad Agent

<!-- Generated from templates/README.md.tmpl by scripts/render.mjs. Edit the template, then run npm run render. -->

Rad Agent is a team agentic environment for the AI-native SDLC, built as a pinned distribution of the [pi coding agent](https://github.com/earendil-works/pi). Its state lives in `~/.rad`, and `RAD_AGENT_HOME` relocates it.

macOS and Linux:

```sh
curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh
```

On Linux the build needs a glibc distribution with `libatomic` (apt: `libatomic1`, dnf: `libatomic`); the installer and `rad-agent update` check that the bundled Node starts and stop with a message if it does not.

Windows (PowerShell):

```powershell
irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
```

## Updating

`rad-agent update` installs the latest release, and `rad-agent update <version>` installs a specific one, newer or older, which is also how you roll back to the previous build. `--force` reinstalls the running version, and `--all` also updates the packages pi has installed. Each download is checked against its published SHA-256 before the switch, so an interrupted or invalid download leaves the current build in place.

An interactive launch shows a one-line notice when a newer release exists, checking at most about once a day and staying silent when offline. Set `RAD_AGENT_NO_UPDATE_CHECK=1` to turn the check off; it is also skipped when `PI_OFFLINE` is set. `rad-agent update` honours `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and pi's `httpProxy` setting.

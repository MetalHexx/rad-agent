# Rad Agent

<!-- Generated from templates/README.md.tmpl by scripts/render.mjs. Edit the template, then run npm run render. -->

Rad Agent is a team agentic environment for the AI-native SDLC, built as a pinned distribution of the [pi coding agent](https://github.com/earendil-works/pi). Its state lives in `~/.rad`, and `RAD_AGENT_HOME` relocates it.

macOS and Linux:

```sh
curl -fsSL https://github.com/MetalHexx/rad-agent/releases/latest/download/install.sh | sh
```

On Linux the build needs a glibc distribution with `libatomic` (apt: `libatomic1`, dnf: `libatomic`); the installer checks that the bundled Node starts and stops with a message if it does not.

Windows (PowerShell):

```powershell
irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
```

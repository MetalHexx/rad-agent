---
name: rad-agent-dev
description: Opens Rad Agent from this checkout in a fresh throwaway environment, in about a second once set up, so a change can be tried by hand. Use after a change the user can see in the terminal (header, welcome, banner, notices), or when they ask to run, open, try or look at the app.
---

# Trying a change by hand

Run from the repo root. Node only, with no packaging or install step; only the way a window is opened differs by OS.

1. `node .claude/skills/rad-agent-dev/scripts/dev.mjs list` shows the scenarios and when to pick each. Choose by what
   must already exist for the change to show (today a first-time user; more as scenarios are added), not by habit.
2. After a change the user can see, **offer** to open it, in one line. When they ask, open it without asking again:
   `node .claude/skills/rad-agent-dev/scripts/dev.mjs run <scenario>`. Add `--no-window` to get a command to paste instead,
   and `--env NAME=VALUE` to set a variable in the app (for example `--env NO_COLOR=1`).
3. Relay its short output, including the "look at" lines. The first run sets itself up (dependencies, `rg` and `fd`) and
   says so once; later runs skip that. Each run gets a fresh state folder in the temp folder, so it never touches the
   user's Rad Agent state or sign-ins (the home folder is left alone, so git and npm still work). The newest 5 are kept.
4. No scenario fits? Add `scenarios/<name>/scenario.json` beside `pristine`. An optional `seed/` is copied into the state
   folder and `workspace/` into the folder the app starts in. Say so, so the user can contribute it.
5. If the launch needed manual fixing (no terminal found, the wrong terminal, a path problem), say so in one line and
   offer to update this skill so it works next time: `scripts/lib/window.mjs` lists the terminals it knows. The user can
   send that change as a pull request.

---
name: rad-agent-guides
description: How to write and keep the AGENTS.md files lean, consistent and high signal. Use when creating a module or a skill, or when adding to, trimming or reviewing any AGENTS.md.
---

# Keeping the AGENTS.md files useful

The root `AGENTS.md` routes; each top-level module has one guide in the format of [template.md](template.md). They exist
so an agent gets its bearings fast without drifting from the code.

**A line earns its place only if a new agent would get it wrong without it.** Keep: what the module owns, boundaries and
rules the code does not show, pitfalls with their symptom, how to test. Leave out: file lists (the tree shows them), what a
compiler or test already enforces (name the test instead, or delete the line once a test enforces it), history,
tutorials, and anything duplicated elsewhere (link to it).

- Imperative, one line per item, naming the file or test that enforces a rule. Read the code before writing a fact.
- Length is guidance, not a limit: about 50 lines for a module guide and 60 for the root. Past that, prune before adding
  (merge or drop the least surprising lines) or ask whether the module should be split. Never cut a useful pitfall just to fit.
- The map stays short: a module or skill is one line in the root file, and detail belongs in its own guide or skill.

## When something is added or changed

- **New folder under `src/`, or a new `scripts/` or `test/` area:** copy `template.md` to its folder as `AGENTS.md`, fill it
  from the code, and add one line to the root module map.
- **New skill in `.claude/skills/`:** add one line to the root skill map.
- **A change that contradicts a guide:** edit the guide in the same commit.
- **A guide that has grown past its guidance, or repeats the code:** trim it as part of the change that grew it.

Nothing automatic checks any of this, so do it by hand before committing.

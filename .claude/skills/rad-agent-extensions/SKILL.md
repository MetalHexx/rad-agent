---
name: rad-agent-extensions
description: How to build a Rad Agent built-in extension. Use when building or changing a built-in extension, its settings, its prompt contribution (system prompt section, tools, guidelines) or its tests.
---

# Rad Agent extensions

A built-in is a small pi extension we ship in every build. Be a good guest: add one concern, keep the prompt
cheap and stable, and degrade quietly when anything is wrong.

## Shape

1. **One concern per folder** in `src/extensions/<name>/`, handed to pi in `src/host/run.ts` as
   `{ name, builtin: true, factory }`. A name never collides with pi's own built-ins (`mcp`, `llama.cpp`,
   `codemode`, `tool-search`). A person switches one off with `-builtin:<name>`.
2. **A thin pi shell over pi-free logic.** The shell only has `import type` from pi: it subscribes to events and
   hands results to pi. Logic lives in `src/<concern>/` and screens in `src/tui-components/`; both take plain
   inputs and return text and decisions. The boundary test enforces this, and `src/settings` and
   `src/tui-components` may not mention pi at all.
3. **Per-session state in the factory closure**, never module scope; pi resets extensions on `/new` and `/reload`.

## Settings and data

Both live in `builtinDir(stateDir, name)` (`<state>/builtin/<name>/`), through `src/settings`:

- Declare a `SettingsSpec`: per key a description (editor-hover prose), an `expects` phrase that completes "must be
  ..." in a problem line (defaults to the description), a default, a JSON Schema fragment and an `accepts` check
  that agrees with it. `loadSettings(dir, spec)` gives values, where each came from, and problems.
- Keep `settings.schema.json` current with `ensureSchemaCopy(dir, settingsSchema(title, spec))`, so editors
  validate and complete the person's file.
- Give each extension one section in `docs/settings.md`.
- Settings come only from the person's own file: never from a project folder, never from pi's `settings.json`.
- Bad input means defaults plus one notice, never a failed launch.

## Prompt contributions

- A named system prompt section through `before_agent_start`:
  `event.systemPromptOptions.sections[name] = text`. pi adds the tags around it.
- Tools get fixed description text and plain JSON Schema `parameters`. TypeBox's `TSchema` is an empty
  interface, so a runtime import buys nothing.
- `promptSnippet` and `promptGuidelines` are dropped under a custom `SYSTEM.md` (`customPrompt`). In that case
  carry the essentials in the section.

## Cache rules

- The tool set may grow once, when a person starts using something, and never shrinks or changes back. Current Claude and OpenAI models keep their cached prompt when a tool is added; older ones lose it once. Removing or swapping a tool loses it everywhere.
- Description text never carries counts, dates or names.
- A section is built once per session and reused.

## Budget

Every addition costs tokens on every turn. `test/unit/extensions/budget.test.ts` measures the additions (tool
definitions, snippets, guideline bullets and the largest section) as `ceil(chars / 4)` tokens against a ceiling,
both normally and with a custom system prompt, where snippets and bullets are dropped and the section carries them.
Never raise a ceiling to make a test pass: shorten the text. A new extension that adds tokens extends that test.
The connected ceiling rose once, from 1,400 to 1,700, when `repo_registry_write` arrived: a new capability, not text
creep. "Shorten, never raise" holds again from 1,700.

## Patterns the write tool sets

- A write is confirmed in code, not asked of the model: the flow returns early without a UI and opens the dialog
  itself, and no parameter can answer it. Everything a dialog shows is sanitized in the pi-free answers module.
- One tool with an `action` enum costs far less than one tool per action.
- Move guidance into answers, not tool text: the answer says what is missing and what to do next, so the definition
  stays short. Tool text stays fixed; only answers vary.

## Worked example

`repo-registry` is the reference: `src/extensions/repo-registry/` is the shell, `src/registry/` the pi-free logic,
`docs/settings.md` its settings section, and `test/integration/repo-registry.integration.test.ts` the stub-model
check. Its rules (fixed section, tool set decided at load, refresh never awaited) are in
`src/extensions/repo-registry/AGENTS.md`.

`work` shows a tool that loads a second one the first time it is used (`work_items` then `work_item`; adding a tool
keeps the prompt cache, removing one would not), and an `action` that is a plain string, not an enum, so an unlisted
action gets an answer instead of a validation error. `test/integration/work-flow.integration.test.ts` plays whole
flows over RPC against the in-memory GitHub, switching `world.login` between restarts to play each person, with the
stub model's script next to each step.

## Notices and the network

- `ctx.ui.notify` throws once the ctx is stale, after `/new` and `/reload`: guard it. `/team` and `/work` tell the person
  something through `say` (`src/extensions/dialogs.ts`), which does, and paints it in the brand's colours.
- A notice never blocks startup, and a handler never awaits network work.
- Any new automatic request updates the README privacy paragraph (`templates/README.md.tmpl`, then
  `npm run render`) and honours `PI_OFFLINE`.

## Testing

- `test/unit/extensions/fake-pi.ts` is a fake pi and fake themes for the shell.
- The logic is tested pi-free in its own unit test, with plain inputs.
- An integration check runs against the stub model: `test/support/stub-model-server.ts` records `toolNames` and
  `messages`, so assert on what the model was actually sent.
- Anything that reaches the network is gated behind `RAD_AGENT_TEST_NETWORK=1` and skipped without it.
- The integration test runs against `dist/` (`npm run build` first) with `PI_OFFLINE=1` through the capture proxy, so a run can prove nothing reached pi.dev.
- Keep source strings ASCII.

## Checklist

- [ ] Guide line in the root `AGENTS.md` and a module `AGENTS.md` for any new `src/<concern>/`
- [ ] Section in `docs/settings.md`, and the schema copy kept current
- [ ] Privacy paragraph updated if there is a new automatic request
- [ ] Budget test covers the new additions
- [ ] Pi-free folders listed in `PI_FREE_DIRS` in `test/unit/host-boundary.test.ts`

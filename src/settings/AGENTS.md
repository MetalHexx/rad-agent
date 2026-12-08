# src/settings

The shared settings resolver every built-in extension uses for its own folder, `<state>/builtin/<name>/`. It knows nothing of pi.

## Owns

- `index.ts`: `SettingsSpec` (one `SettingSpec` per key: description, optional `expects`, default, JSON Schema fragment, `accepts`), `resolveSettings` (per key, across layers in priority order), `loadSettings` (the person's file, then defaults), `settingsSchema`, and the file helpers `readSettingsFile`, `updateSettingsFile`, `ensureSchemaCopy`. `builtinDir` names the folder.

## Rules

- Settings come only from the person's own `settings.json` in that folder: never from a project folder, never from pi's `settings.json`. A team layer later slots in between the person and the defaults; callers do not change.
- Bad input degrades to defaults plus one notice line per problem, never a failed launch. No function here throws: a failure comes back as a problem string.
- Every write goes through a temp file and `renameSync`. An unparseable `settings.json` is never overwritten.
- `description` is editor-hover prose. A problem line reads `"<key>" must be <expects ?? description>`, so give `expects` (a noun phrase such as "a whole number from 0 to 100") unless the description already reads that way.
- A spec's `accepts` must agree with its `schema`; the schema file is what editors validate against.
- Pi-free, Node built-ins only, and no mention of `@earendil-works/` at all (`host-boundary.test.ts` checks the folder).

## Tests

`test/unit/settings.test.ts`, in temp folders; a failed write is simulated with a file where the folder should be.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SCHEMA_FILE,
  SETTINGS_FILE,
  builtinDir,
  ensureSchemaCopy,
  loadSettings,
  readSettingsFile,
  resolveSettings,
  settingsSchema,
  updateSettingsFile,
  type SettingsSpec,
} from "../../src/settings/index.js";

const isCount = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;

const SPEC: SettingsSpec = {
  limit: {
    description: "a whole number from 0 to 100",
    default: 20,
    schema: { type: "integer", minimum: 0, maximum: 100 },
    accepts: isCount,
  },
  mode: {
    description: "one of: fast, slow",
    default: undefined,
    schema: { enum: ["fast", "slow"] },
    accepts: (v) => v === "fast" || v === "slow",
  },
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rad-settings-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("resolveSettings", () => {
  it("resolves each key from the first layer that has an accepted value", () => {
    const result = resolveSettings(SPEC, [
      { name: "person", values: { limit: 5 } },
      { name: "team", values: { limit: 50, mode: "slow" } },
    ]);
    expect(result.values).toEqual({ limit: 5, mode: "slow" });
    expect(result.from).toEqual({ limit: "person", mode: "team" });
    expect(result.problems).toEqual([]);
  });

  it("falls through a rejected value to the next layer, then the default, with one problem each", () => {
    const result = resolveSettings(SPEC, [
      { name: "person", values: { limit: 500 } },
      { name: "team", values: { limit: "x" } },
    ]);
    expect(result.values.limit).toBe(20);
    expect(result.from.limit).toBe("default");
    expect(result.problems).toHaveLength(2);
    expect(result.problems[0]).toBe('settings.json: "limit" must be a whole number from 0 to 100; using 20');
  });

  it("words a problem with `expects` when the description is free prose", () => {
    const spec: SettingsSpec = {
      limit: { ...SPEC.limit!, description: "How many items to list.", expects: "a whole number from 0 to 100" },
    };
    const result = resolveSettings(spec, [{ name: "person", values: { limit: 500 } }]);
    expect(result.problems).toEqual(['settings.json: "limit" must be a whole number from 0 to 100; using 20']);
  });

  it("leaves a key with no default unset, and ignores unknown keys and $schema", () => {
    const result = resolveSettings(SPEC, [{ name: "person", values: { $schema: "./x", other: 1 } }]);
    expect(result.values).toEqual({ limit: 20, mode: undefined });
    expect(result.from.mode).toBe("default");
    expect(result.problems).toEqual([]);
  });
});

describe("reading", () => {
  it("treats a missing file as no values and no problem", () => {
    expect(readSettingsFile(dir)).toEqual({ values: {} });
  });

  it("reports unparseable and non-object files and falls back to defaults", () => {
    for (const text of ["{ nope", "[1]", "3"]) {
      writeFileSync(join(dir, SETTINGS_FILE), text);
      expect(readSettingsFile(dir)).toEqual({
        values: {},
        problem: "settings.json could not be read; using defaults",
      });
    }
    const loaded = loadSettings(dir, SPEC);
    expect(loaded.values.limit).toBe(20);
    expect(loaded.problems).toEqual(["settings.json could not be read; using defaults"]);
  });

  it("loads the person's file over the defaults", () => {
    writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify({ limit: 7, mode: "fast" }));
    const loaded = loadSettings(dir, SPEC);
    expect(loaded.values).toEqual({ limit: 7, mode: "fast" });
    expect(loaded.from).toEqual({ limit: "person", mode: "person" });
  });

  it("names the extension folder under builtin", () => {
    expect(builtinDir(join("a", "state"), "x")).toBe(join("a", "state", "builtin", "x"));
  });
});

describe("updateSettingsFile", () => {
  it("creates the folder, writes $schema first, and deletes a key set to undefined", () => {
    const target = join(dir, "builtin", "x");
    expect(updateSettingsFile(target, { limit: 3, mode: "fast" })).toBeUndefined();
    expect(updateSettingsFile(target, { mode: undefined })).toBeUndefined();
    const text = readFileSync(join(target, SETTINGS_FILE), "utf8");
    expect(Object.keys(JSON.parse(text))).toEqual(["$schema", "limit"]);
    expect(JSON.parse(text).$schema).toBe("./settings.schema.json");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("refuses to overwrite an unparseable file", () => {
    writeFileSync(join(dir, SETTINGS_FILE), "{ hand edited");
    expect(updateSettingsFile(dir, { limit: 1 })).toEqual(expect.any(String));
    expect(readFileSync(join(dir, SETTINGS_FILE), "utf8")).toBe("{ hand edited");
  });

  it("returns a problem instead of throwing when the write fails", () => {
    const blocker = join(dir, "file");
    writeFileSync(blocker, "x");
    expect(updateSettingsFile(join(blocker, "sub"), { limit: 1 })).toEqual(expect.any(String));
  });
});

describe("ensureSchemaCopy", () => {
  const schema = settingsSchema("X settings", SPEC);

  it("writes only when the folder exists and the text differs", () => {
    const missing = join(dir, "absent");
    expect(ensureSchemaCopy(missing, schema)).toBeUndefined();
    expect(() => statSync(missing)).toThrow();

    const file = join(dir, SCHEMA_FILE);
    expect(ensureSchemaCopy(dir, schema)).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(schema, null, 2)}\n`);

    const before = statSync(file).mtimeMs;
    expect(ensureSchemaCopy(dir, schema)).toBeUndefined();
    expect(statSync(file).mtimeMs).toBe(before);

    ensureSchemaCopy(dir, { ...schema, title: "Changed" });
    expect(JSON.parse(readFileSync(file, "utf8")).title).toBe("Changed");
  });

  it("returns a problem instead of throwing when the write fails", () => {
    mkdirSync(join(dir, SCHEMA_FILE));
    expect(ensureSchemaCopy(dir, schema)).toEqual(expect.any(String));
  });
});

describe("settingsSchema", () => {
  it("describes each key, carries defaults, and rejects unknown keys", () => {
    const schema = settingsSchema("X settings", SPEC) as {
      title: string;
      additionalProperties: boolean;
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.title).toBe("X settings");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.limit).toMatchObject({ description: SPEC.limit!.description, default: 20, type: "integer" });
    expect(schema.properties.mode).not.toHaveProperty("default");
    expect(schema.properties.$schema).toEqual({ type: "string" });
  });
});

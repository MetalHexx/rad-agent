/**
 * Scenarios: the starting environments the dev launcher can open. Each is a folder under `scenarios/` holding a
 * `scenario.json`, plus an optional `seed/` (copied into the state folder) and `workspace/` (copied into the folder the
 * app starts in). A scenario's optional `agent` object holds app settings (`defaultProvider`, `defaultModel`,
 * `defaultThinkingLevel`) that the launcher writes into the state folder each time the app opens.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const KEYS = new Set(["title", "use", "look", "env", "agent"]);
// The app's own settings a scenario may set, in `<state>/agent/settings.json`: the model and how hard it thinks.
const AGENT_KEYS = new Set(["defaultProvider", "defaultModel", "defaultThinkingLevel"]);

/** Checks one scenario's JSON and returns it with defaults filled in. Throws a message naming the first problem. */
export function parseScenario(name, value) {
  const where = `scenario "${name}"`;
  if (!NAME.test(name)) throw new Error(`${where}: the folder name must be lowercase letters, digits and dashes`);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where}: scenario.json must be an object`);
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new Error(`${where}: unknown key "${key}"`);
  for (const key of ["title", "use"]) {
    if (typeof value[key] !== "string" || value[key].trim() === "") throw new Error(`${where}: "${key}" must be a non-empty string`);
  }
  const look = value.look ?? [];
  if (!Array.isArray(look) || look.some((line) => typeof line !== "string")) throw new Error(`${where}: "look" must be a list of strings`);
  const env = value.env ?? {};
  if (typeof env !== "object" || env === null || Array.isArray(env) || Object.values(env).some((v) => typeof v !== "string")) {
    throw new Error(`${where}: "env" must map names to strings`);
  }
  const agent = value.agent ?? {};
  if (typeof agent !== "object" || agent === null || Array.isArray(agent)) throw new Error(`${where}: "agent" must be an object`);
  for (const [key, setting] of Object.entries(agent)) {
    if (!AGENT_KEYS.has(key)) throw new Error(`${where}: unknown agent setting "${key}"; use ${[...AGENT_KEYS].join(", ")}`);
    if (typeof setting !== "string" || setting.trim() === "") throw new Error(`${where}: agent setting "${key}" must be a non-empty string`);
  }
  return { name, title: value.title.trim(), use: value.use.trim(), look, env, ...(Object.keys(agent).length > 0 ? { agent } : {}) };
}

/** Every scenario under `dir`, sorted by name. A folder without a `scenario.json` is skipped; a broken one throws. */
export function loadScenarios(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(dir, entry.name, "scenario.json");
    if (!existsSync(file)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`scenario "${entry.name}": scenario.json is not valid JSON (${error.message})`);
    }
    found.push(parseScenario(entry.name, parsed));
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** What `list` prints: one line per scenario, saying what it is and when to pick it. */
export function listText(scenarios) {
  if (scenarios.length === 0) return "no scenarios; add scenarios/<name>/scenario.json";
  return scenarios.map((s) => `${s.name}: ${s.title}. Use when ${s.use}`).join("\n");
}

/**
 * Reads `run`'s arguments: the scenario name, `--no-window`, `--cwd <folder>` (where the app starts, instead of the run's
 * own empty workspace), and any number of `--env NAME=VALUE`, which are set in the app after the scenario's own (for
 * example `--env NO_COLOR=1`). Throws a message naming the first problem.
 */
export function parseRunArgs(args) {
  const parsed = { name: undefined, noWindow: false, env: {}, cwd: undefined };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--no-window") {
      parsed.noWindow = true;
    } else if (arg === "--cwd") {
      const folder = args[++i];
      if (folder === undefined || folder.trim() === "" || folder.startsWith("--")) throw new Error("--cwd needs a folder");
      parsed.cwd = folder;
    } else if (arg === "--env") {
      const pair = args[++i] ?? "";
      const at = pair.indexOf("=");
      if (at < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(pair.slice(0, at))) throw new Error("--env needs NAME=VALUE");
      parsed.env[pair.slice(0, at)] = pair.slice(at + 1);
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option ${arg}`);
    } else if (parsed.name === undefined) {
      parsed.name = arg;
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  return parsed;
}

#!/usr/bin/env node
/**
 * Opens Rad Agent from this checkout in a fresh, throwaway environment, fast. Node only; only the way a window is opened
 * differs by OS. See ../SKILL.md for when to use it.
 *
 *   node dev.mjs list                          the scenarios, and when to pick each
 *   node dev.mjs run <scenario> [--no-window] [--cwd <folder>] [--env NAME=VALUE]...
 *                                              prepare a run, then open it in a new terminal window; --cwd is the
 *                                              folder the app starts in (default: the run's own empty workspace)
 *   node dev.mjs exec <run-dir>                run a prepared run in this terminal (what the new window does)
 *   node dev.mjs setup [--force]               do the first-time setup now (run does it on its own)
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  applyAgentSettings,
  buildChildEnv,
  buildIfStale,
  createRunFolder,
  ensureDependencies,
  ensureTools,
  lockHash,
  markRunning,
  meetsNode,
  nodeFloor,
  pruneRuns,
  readSetup,
  seedRun,
  setupAction,
  writeSetup,
} from "./lib/prepare.mjs";
import { listText, loadScenarios, parseRunArgs } from "./lib/scenarios.mjs";
import { hasCommand, openWindow, pasteCommand, windowPlan } from "./lib/window.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..", "..");
const scenariosDir = join(here, "..", "scenarios");
const product = JSON.parse(readFileSync(join(root, "product.json"), "utf8"));
// Named from the product, so a rename carries through: a temp folder and a window title with no spaces.
const devName = `${product.command}-dev`;
const runsBase = join(tmpdir(), devName);
const USAGE = "usage: node dev.mjs list | run <scenario> [--no-window] [--cwd <folder>] [--env NAME=VALUE]... | exec <run-dir> | setup [--force]";

const out = (line = "") => process.stdout.write(`${line}\n`);
const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const importDist = (file) => import(pathToFileURL(join(root, "dist", file)).href);

/** Waits for Enter, so a window that is about to close does not take its error message with it. */
function pause() {
  if (!process.stdin.isTTY) return Promise.resolve();
  try {
    process.stdin.setRawMode?.(false);
  } catch {
    // not a raw-capable terminal
  }
  process.stdout.write("Press Enter to close.");
  return new Promise((done) => {
    process.stdin.once("data", () => done());
    process.stdin.resume();
  });
}

/** Everything a run needs that does not depend on the scenario. Throws a readable message when something cannot be had. */
async function prepare({ force = false, noteSetup }) {
  const floor = nodeFloor(root);
  if (!meetsNode(process.version, floor)) throw new Error(`Node ${floor} or newer is needed (this is ${process.version})`);

  const notes = [];
  const started = Date.now();
  const lock = lockHash(root);
  const action = setupAction(readSetup(root), lock, force);
  // A lockfile that moved since the record was made means node_modules may be stale.
  if (ensureDependencies(root, force || action === "refresh")) notes.push("installed dependencies");

  const build = buildIfStale(root);
  const { currentTarget } = await importDist("layout.js");
  const target = currentTarget();

  let tools;
  let toolsNote;
  if (!target) {
    toolsNote = `none: no build target for ${process.platform}/${process.arch}; pi will download its own`;
  } else {
    try {
      const before = Date.now();
      tools = await ensureTools({ root, target, log: (line) => process.stderr.write(`${line}\n`) });
      if (Date.now() - before > 2000) notes.push("fetched rg and fd");
    } catch (error) {
      toolsNote = `none: ${error.message}; pi will download its own`;
    }
  }
  if (tools) toolsNote = tools.versions;

  const plan = windowPlan({ ...windowInputs(), runDir: "" });
  if (action !== "none") {
    writeSetup(root, { lock, target: target ?? null, window: plan?.id ?? null, at: new Date().toISOString() });
    notes.push(plan ? `terminal: ${plan.label}` : "no terminal found");
    const seconds = Math.round((Date.now() - started) / 1000);
    const what = action === "first" ? "first-time setup done" : "setup refreshed, the lockfile changed";
    noteSetup?.(`${what} in ${seconds}s (${notes.join(", ")}); later runs skip it`);
  }
  return { build, tools, toolsNote };
}

function windowInputs() {
  const node = process.execPath;
  return {
    platform: process.platform,
    env: process.env,
    has: (command) => hasCommand(command, process.env, process.platform),
    node,
    script: join(here, "dev.mjs"),
    title: devName,
  };
}

async function list() {
  out(listText(loadScenarios(scenariosDir)));
}

async function run(args) {
  const { name, noWindow, env: extraEnv, cwd: given } = parseRunArgs(args);
  const startIn = given === undefined ? undefined : resolve(given);
  if (startIn !== undefined && !isDirectory(startIn)) throw new Error(`--cwd ${given} is not a folder`);
  const scenarios = loadScenarios(scenariosDir);
  if (!name) throw new Error(`name a scenario: ${scenarios.map((s) => s.name).join(", ") || "(none)"}`);
  const scenario = scenarios.find((s) => s.name === name);
  if (!scenario) throw new Error(`unknown scenario "${name}"; available: ${scenarios.map((s) => s.name).join(", ")}`);

  const lines = [];
  const prepared = await prepare({ noteSetup: (line) => lines.push(`setup: ${line}`) });
  const { envName, ENV_NO_UPDATE_CHECK } = await importDist("product.js");

  const folder = createRunFolder(runsBase, scenario.name);
  seedRun(join(scenariosDir, scenario.name), folder);
  pruneRuns(runsBase, 5);
  const launch = {
    scenario: scenario.name,
    node: process.execPath,
    cli: join(root, "dist", "cli.js"),
    cwd: startIn ?? folder.workspace,
    state: folder.state,
    ...(scenario.agent ? { agent: scenario.agent } : {}),
    set: { [envName("HOME")]: folder.state, [ENV_NO_UPDATE_CHECK]: "1", ...scenario.env, ...extraEnv },
    pathAppend: prepared.tools ? [prepared.tools.folder] : [],
  };
  writeFileSync(join(folder.dir, "launch.json"), `${JSON.stringify(launch, null, 2)}\n`);

  lines.push(`${scenario.name}: ${scenario.title}`);
  if (startIn !== undefined) lines.push(`cwd: ${startIn}`);
  if (scenario.agent) lines.push(`model: ${scenario.agent.defaultModel ?? "the app's own"}, thinking ${scenario.agent.defaultThinkingLevel ?? "as the app has it"} (set each time the app opens; remove "agent" from ${join(folder.dir, "launch.json")} to keep your own)`);
  lines.push(`build: ${prepared.build.rebuilt ? `rebuilt (${prepared.build.seconds}s)` : "up to date"}`);
  lines.push(`tools: ${prepared.toolsNote}`);

  const inputs = { ...windowInputs(), runDir: folder.dir };
  const command = pasteCommand(process.platform, inputs.script, folder.dir);
  const plan = noWindow ? undefined : windowPlan(inputs);
  let opened = false;
  let why = noWindow ? "not opened (--no-window)" : "no terminal found here";
  if (plan) {
    const result = await openWindow(plan);
    opened = result.ok;
    if (opened) lines.push(`window: opened in ${plan.label}`);
    else why = `could not open ${plan.label}: ${result.error}`;
  }
  if (!opened) lines.push(`window: ${why}. Run this in a terminal:\n  ${command}`);
  if (scenario.look.length > 0) lines.push(`look at:\n${scenario.look.map((line) => `  - ${line}`).join("\n")}`);
  out(lines.join("\n"));
}

async function exec(args) {
  const dir = args[0];
  const file = dir && join(resolve(dir), "launch.json");
  if (!file || !existsSync(file)) {
    process.stderr.write(`no run folder at ${dir ?? "(none given)"}. They are kept for the newest 5 runs; start again with: node dev.mjs run <scenario>\n`);
    await pause();
    process.exitCode = 1;
    return;
  }
  const launch = JSON.parse(readFileSync(file, "utf8"));
  const problem = launch.agent && launch.state ? applyAgentSettings(launch.state, launch.agent) : undefined;
  if (problem) process.stderr.write(`${problem}\n`);
  // While the app runs, pruning leaves this folder alone.
  const unmark = markRunning(resolve(dir));
  const result = spawnSync(launch.node, [launch.cli], {
    cwd: launch.cwd,
    env: buildChildEnv(process.env, launch),
    stdio: "inherit",
  });
  unmark();
  if (result.error || result.status !== 0) {
    const how = result.error ? result.error.message : result.signal ? `signal ${result.signal}` : `code ${result.status}`;
    process.stderr.write(`\nRad Agent stopped (${how}).\n`);
    await pause();
    process.exitCode = result.status || 1;
  }
}

async function setup(args) {
  const lines = [];
  const prepared = await prepare({ force: args.includes("--force"), noteSetup: (line) => lines.push(line) });
  lines.push(`build: ${prepared.build.rebuilt ? `rebuilt (${prepared.build.seconds}s)` : "up to date"}`);
  lines.push(`tools: ${prepared.toolsNote}`);
  out(lines.join("\n"));
}

const COMMANDS = { list, run, exec, setup };
const [command, ...rest] = process.argv.slice(2);
if (!COMMANDS[command]) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
try {
  await COMMANDS[command](rest);
} catch (error) {
  process.stderr.write(`dev: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

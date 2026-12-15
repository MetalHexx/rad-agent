/**
 * Everything the launcher does before a window opens: check the toolchain, rebuild only when the sources changed, fetch the
 * pinned `rg` and `fd` once, lay out a fresh run folder, and work out the environment the app runs in.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { extractArchive, fetchPinned } from "../../../../../scripts/lib/pinned-download.mjs";
import { TOOL_IDS, parseToolsPin, toolArchiveName, toolBinaryName, toolDownloadUrl } from "../../../../../scripts/lib/tools.mjs";

const SOURCE_FILES = ["product.json", "brand.json", "tsconfig.json", "tsconfig.build.json"];
const STAMP = join("dist", ".dev-stamp");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** `a.b.c` as three numbers; a version with a pre-release or build suffix is read up to the suffix. */
const parts = (version) => version.split(/[-+]/)[0].split(".").map((n) => Number.parseInt(n, 10) || 0);

/** True when `version` (like `22.19.0`, with or without a leading `v`) is at least `floor`. */
export function meetsNode(version, floor) {
  const have = parts(version.replace(/^v/, ""));
  const need = parts(floor);
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) !== (need[i] ?? 0)) return (have[i] ?? 0) > (need[i] ?? 0);
  }
  return true;
}

/** The Node floor from `package.json`'s `engines.node` (`>=22.19.0`). */
export const nodeFloor = (root) => (readJson(join(root, "package.json")).engines?.node ?? ">=22.19.0").replace(/^[^\d]*/, "");

// --- the build ---------------------------------------------------------------------------------------------------

/** Every `.ts` file under `dir`, as `{ file, time }`. */
function listSources(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listSources(full));
    else if (entry.name.endsWith(".ts")) found.push({ file: full, time: statSync(full).mtimeMs });
  }
  return found;
}

/**
 * What `dist/` is built from: the newest time among the sources and the config files, and a hash of the sources' names,
 * so a deleted or renamed file is noticed as well as an edited one.
 */
export function sourceState(root) {
  const sources = listSources(join(root, "src"));
  let newest = Math.max(0, ...sources.map((source) => source.time));
  for (const file of SOURCE_FILES) if (existsSync(join(root, file))) newest = Math.max(newest, statSync(join(root, file)).mtimeMs);
  const names = sources.map((source) => relative(root, source.file).split(sep).join("/")).sort().join("\n");
  return { newest, listHash: createHash("sha256").update(names).digest("hex").slice(0, 16) };
}

/** True when `dist/` is missing, or what it is built from changed since the last build this launcher made. */
export function isBuildStale(root) {
  const stamp = join(root, STAMP);
  if (!existsSync(stamp) || !existsSync(join(root, "dist", "cli.js"))) return true;
  const { newest, listHash } = sourceState(root);
  return newest > statSync(stamp).mtimeMs || readFileSync(stamp, "utf8").trim() !== listHash;
}

/** Runs a command to completion without printing; on failure throws with the first `lines` lines it said. */
function runQuiet(command, args, options, what, lines = 15) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error || result.status !== 0) {
    const said = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(0, lines).join("\n");
    throw new Error(`${what} failed${result.error ? `: ${result.error.message}` : ""}${said ? `\n${said}` : ""}`);
  }
}

/** Installs dependencies when `node_modules` is missing, or when `force` says the lockfile moved. Returns true when it did. */
export function ensureDependencies(root, force = false) {
  if (!force && existsSync(join(root, "node_modules", "typescript"))) return false;
  const args = ["ci", "--no-audit", "--no-fund"];
  if (process.platform === "win32") runQuiet(`npm.cmd ${args.join(" ")}`, [], { cwd: root, shell: true }, "npm ci");
  else runQuiet("npm", args, { cwd: root }, "npm ci");
  return true;
}

/** Compiles with the repo's own TypeScript when the sources changed. Returns `{ rebuilt, seconds }`; throws on a compile error. */
export function buildIfStale(root) {
  if (!isBuildStale(root)) return { rebuilt: false, seconds: 0 };
  const started = Date.now();
  const { listHash } = sourceState(root);
  // tsc never deletes output, so a renamed or deleted source would leave its old file in dist/ (and in a release).
  // Compiling takes about a second, so start from nothing.
  rmSync(join(root, "dist"), { recursive: true, force: true });
  runQuiet(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json"], { cwd: root }, "tsc");
  writeFileSync(join(root, STAMP), `${listHash}\n`);
  return { rebuilt: true, seconds: Math.round((Date.now() - started) / 1000) };
}

// --- rg and fd ---------------------------------------------------------------------------------------------------

/** The folder holding this pin's `rg` and `fd`, named for their versions so a moved pin gets a fresh one. */
export function toolsFolder(root, target, pins) {
  const key = TOOL_IDS.map((tool) => `${tool}-${pins[tool].version}`).join("_");
  return join(root, ".cache", "dev-tools", target, key);
}

/**
 * Makes sure the pinned `rg` and `fd` are unpacked in one folder and returns it. Archives come from the same cache and
 * checksum check as the packager, so a release build and a dev run use the same bytes. Does nothing when already done.
 */
export async function ensureTools({ root, target, log }) {
  const pins = parseToolsPin(readJson(join(root, "build", "tools.json")));
  const folder = toolsFolder(root, target, pins);
  const binaries = TOOL_IDS.map((tool) => toolBinaryName(tool, target));
  if (binaries.every((name) => existsSync(join(folder, name)))) return { folder, versions: describeTools(pins) };

  const building = `${folder}.partial`;
  rmSync(building, { recursive: true, force: true });
  mkdirSync(building, { recursive: true });
  for (const tool of TOOL_IDS) {
    const pin = pins[tool];
    const file = toolArchiveName(tool, pin.version, target);
    const archive = await fetchPinned({
      url: toolDownloadUrl(tool, pin.version, file),
      file,
      expected: pin.sha256[file],
      cacheDir: join(root, ".cache", "tools"),
      pinFile: "build/tools.json",
      log,
    });
    const work = join(building, `.${tool}-extract`);
    const unpacked = extractArchive(archive, work);
    const binary = toolBinaryName(tool, target);
    if (!existsSync(join(unpacked, binary))) throw new Error(`${file} has no ${binary}`);
    copyFileSync(join(unpacked, binary), join(building, binary));
    if (!target.startsWith("windows-")) chmodSync(join(building, binary), 0o755);
    rmSync(work, { recursive: true, force: true });
  }
  rmSync(folder, { recursive: true, force: true });
  renameSync(building, folder);
  return { folder, versions: describeTools(pins) };
}

const describeTools = (pins) => TOOL_IDS.map((tool) => `${tool} ${pins[tool].version}`).join(", ");

// --- first-time setup, remembered --------------------------------------------------------------------------------

const SETUP_FILE = (root) => join(root, ".cache", "dev-setup.json");

/** A short hash of the lockfile. The setup record holds it, so a lockfile that moved since is noticed and `npm ci` runs again. */
export function lockHash(root) {
  return createHash("sha256").update(readFileSync(join(root, "package-lock.json"))).digest("hex").slice(0, 16);
}

/** What setup must do: `first` with no record (or when forced), `refresh` when the lockfile moved since, else `none`. */
export function setupAction(record, lock, force = false) {
  if (!record || force) return "first";
  return record.lock === lock ? "none" : "refresh";
}

export function readSetup(root) {
  try {
    return readJson(SETUP_FILE(root));
  } catch {
    return undefined;
  }
}

export function writeSetup(root, record) {
  mkdirSync(join(root, ".cache"), { recursive: true });
  writeFileSync(SETUP_FILE(root), `${JSON.stringify(record, null, 2)}\n`);
}

// --- the environment the app runs in -----------------------------------------------------------------------------

/**
 * Variables a dev run must not inherit: pi's own levers (`PI_*`) and provider credentials, so a key in the developer's
 * shell cannot sign the app in and spoil a pristine run. It starts from the rule in `test/support/sandbox.ts` and adds
 * the file-pointing variants pi also reads (`ANTHROPIC_IDENTITY_TOKEN_FILE`, `AWS_WEB_IDENTITY_TOKEN_FILE`) and
 * secrets and passwords. `NO_COLOR` and `FORCE_COLOR` go too: a shell (an agent's included) often sets one, and the app
 * would then draw with no brand colours without anyone asking; `--env NO_COLOR=1` still turns it on for a run.
 * `GITHUB_TOKEN` and `GH_TOKEN` stay because git and `gh` still need them.
 */
export function isScrubbed(name) {
  const key = name.toUpperCase();
  if (key === "GITHUB_TOKEN" || key === "GH_TOKEN") return false;
  return (
    key === "NO_COLOR" ||
    key === "FORCE_COLOR" ||
    key.startsWith("PI_") ||
    key.endsWith("_API_KEY") ||
    key.endsWith("_TOKEN") ||
    key.endsWith("_TOKEN_FILE") ||
    key.endsWith("_SECRET") ||
    key.endsWith("_PASSWORD") ||
    key.includes("_ACCESS_KEY") ||
    key.startsWith("AWS_") ||
    key.startsWith("GOOGLE_") ||
    key.startsWith("AZURE_")
  );
}

/** Sets `name`, first removing every spelling of it (`Path` and `PATH` are one variable on Windows). */
function setVar(env, name, value) {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
  env[name] = value;
}

/**
 * The app's environment: `base` minus the scrubbed variables, then `set` (the run's own variables, the scenario's last),
 * then `pathAppend` added after the PATH entries already there, so a copy of `rg` the user has still wins. `HOME` is left
 * alone so git keeps working. Pure: it reads nothing but its arguments.
 */
export function buildChildEnv(base, { set = {}, pathAppend = [] }, platform = process.platform) {
  const env = {};
  for (const [key, value] of Object.entries(base)) if (value !== undefined && !isScrubbed(key)) env[key] = value;
  for (const [key, value] of Object.entries(set)) setVar(env, key, value);
  if (pathAppend.length > 0) {
    const win = platform === "win32";
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    const entries = (env[pathKey] ?? "").split(win ? ";" : ":").filter(Boolean);
    const seen = new Set(entries.map((entry) => (win ? entry.toLowerCase() : entry)));
    for (const add of pathAppend) {
      if (seen.has(win ? add.toLowerCase() : add)) continue;
      entries.push(add);
      seen.add(win ? add.toLowerCase() : add);
    }
    setVar(env, pathKey, entries.join(win ? ";" : ":"));
  }
  return env;
}

/**
 * Merges a scenario's `agent` settings (a small model and a low thinking level, so a hand run costs little and shows
 * whether the tool text works for a weak model) into `<state>/agent/settings.json`, keeping every other key. The launcher
 * does this each time the app opens, because `/login` writes the provider's default model there and would otherwise
 * replace it. Returns a problem when the file can't be read or written, and then leaves it as it was; `undefined` otherwise.
 */
export function applyAgentSettings(state, agent) {
  if (!agent || Object.keys(agent).length === 0) return undefined;
  const file = join(state, "agent", "settings.json");
  let current = {};
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return `${file} is not valid JSON, so the agent settings were not applied`;
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return `${file} is not a JSON object, so the agent settings were not applied`;
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...current, ...agent }, null, 2)}\n`);
  } catch (error) {
    return `${file} could not be written (${error?.code ?? "error"}), so the agent settings were not applied`;
  }
  return undefined;
}

// --- run folders -------------------------------------------------------------------------------------------------

/** `<base>/<scenario>-<UTC time to the millisecond>` with empty `state/` and `workspace/` inside. */
export function createRunFolder(base, scenario, now = new Date()) {
  const iso = now.toISOString();
  const stamp = `${iso.slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}${iso.slice(20, 23)}`;
  const dir = join(base, `${scenario}-${stamp}`);
  mkdirSync(join(dir, "state"), { recursive: true });
  mkdirSync(join(dir, "workspace"), { recursive: true });
  return { dir, state: join(dir, "state"), workspace: join(dir, "workspace") };
}

/** Copies the scenario's `seed/` into the state folder and its `workspace/` into the folder the app starts in. */
export function seedRun(scenarioDir, run) {
  for (const [from, to] of [["seed", run.state], ["workspace", run.workspace]]) {
    if (existsSync(join(scenarioDir, from))) cpSync(join(scenarioDir, from), to, { recursive: true });
  }
}

const PID_FILE = "exec.pid";

/** Records that this process is running the app from `dir`, so pruning leaves the folder alone. Returns the undo. */
export function markRunning(dir) {
  const file = join(dir, PID_FILE);
  writeFileSync(file, `${process.pid}\n`);
  return () => rmSync(file, { force: true });
}

/** True when the process that marked `dir` as running is still alive. A crashed run leaves a stale mark that reads as dead. */
export function isRunning(dir) {
  try {
    process.kill(Number.parseInt(readFileSync(join(dir, PID_FILE), "utf8"), 10), 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM"; // alive, but not ours to signal
  }
}

/** Deletes all but the newest `keep` run folders under `base`, never one whose app is still running. Best effort. */
export function pruneRuns(base, keep = 5) {
  if (!existsSync(base)) return [];
  const runs = readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ dir: join(base, entry.name), time: statSync(join(base, entry.name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  const removed = [];
  for (const old of runs.slice(keep)) {
    if (isRunning(old.dir)) continue;
    try {
      rmSync(old.dir, { recursive: true, force: true });
      removed.push(old.dir);
    } catch {
      // still in use; the next run tries again
    }
  }
  return removed;
}

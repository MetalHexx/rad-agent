import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpBullets, planBump } from "./lib/bump-plan.mjs";
import { addBumpEntry, dateOf } from "./lib/changelog.mjs";
import { PI_PACKAGE, coolingOffCutoff, eligibleVersions, nextPatch, pickBumpTarget } from "./lib/pi-bump-core.mjs";
import { pickToolTarget } from "./lib/tools-bump-core.mjs";
import { fetchReleases, repinTools } from "./lib/tools-pin.mjs";
import { TOOL_IDS, parseToolsPin } from "./lib/tools.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TOOLS_FILE = join(root, "build", "tools.json");
const CHANGELOG_FILE = join(root, "CHANGELOG.md");
const USAGE = "usage: node scripts/pi-bump.mjs [--apply] [--json]";

/** Every argument is a package spec, a flag or a validated version, so none needs shell quoting on Windows. */
function npm(args) {
  const options = { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
  const result =
    process.platform === "win32"
      ? spawnSync(`npm ${args.join(" ")}`, { ...options, shell: true })
      : spawnSync("npm", args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")} failed (${result.status}): ${result.stderr.trim()}`);
  return result.stdout;
}

function npmJson(args) {
  const output = npm([...args, "--json"]).trim();
  return output ? JSON.parse(output) : undefined;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const githubToken = () => process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

/** Finds the newest eligible, non-deprecated release; `deprecated` is queried only for candidates, newest first. */
function findTarget(current, now) {
  const { versions, time } = npmJson(["view", PI_PACKAGE, "versions", "time"]);
  const deprecated = {};
  for (const version of eligibleVersions({ current, versions, time, now })) {
    deprecated[version] = npmJson(["view", `${PI_PACKAGE}@${version}`, "deprecated"]);
    if (!deprecated[version]) break;
  }
  return pickBumpTarget({ current, versions, time, deprecated, now });
}

/** The newest eligible release of each bundled tool, or null for a tool with nothing newer than its pin. */
async function findToolTargets(now) {
  const pins = parseToolsPin(readJson(TOOLS_FILE));
  const found = {};
  for (const tool of TOOL_IDS) {
    const releases = await fetchReleases(tool, { token: githubToken() });
    const target = pickToolTarget({ tool, current: pins[tool].version, releases, now });
    found[tool] = target
      ? { current: pins[tool].version, target: target.version, publishedAt: target.publishedAt }
      : null;
  }
  return found;
}

/**
 * `--before` makes npm treat every transitive dependency it re-resolves as if the registry stopped at the cutoff, so a
 * freshly published (possibly compromised) transitive release is never pulled in.
 */
function applyPiBump(target, now) {
  const before = `--before=${coolingOffCutoff(now)}`;
  const install = (...specs) => npm(["install", ...specs, "--save-exact", "--ignore-scripts", before]);

  install(`${PI_PACKAGE}@${target}`);

  const piUndici = readJson(join(root, "node_modules", PI_PACKAGE, "package.json")).dependencies?.undici;
  const ownUndici = readJson(join(root, "package.json")).dependencies.undici;
  if (piUndici && piUndici !== ownUndici) {
    if (!/^\d+\.\d+\.\d+$/.test(piUndici)) {
      throw new Error(`pi ${target} depends on undici ${piUndici}, which is not an exact version to dedupe against`);
    }
    install(`${PI_PACKAGE}@${target}`, `undici@${piUndici}`);
  }
}

/** Moves whatever was found, then takes Rad Agent's next patch version, with its changelog entry, so the merge makes a release. */
async function applyBump({ pi, tools }, now) {
  if (pi) applyPiBump(pi.target, now);

  const moves = Object.fromEntries(TOOL_IDS.filter((tool) => tools[tool]).map((tool) => [tool, tools[tool].target]));
  if (Object.keys(moves).length > 0) {
    // Progress goes to stderr: stdout carries the JSON result.
    await repinTools(TOOLS_FILE, moves, { token: githubToken(), log: (line) => console.error(line) });
  }

  const version = nextPatch(readJson(join(root, "package.json")).version);
  npm(["version", version, "--no-git-tag-version"]);
  const entry = { version, date: dateOf(now), bullets: bumpBullets({ pi, tools }) };
  writeFileSync(CHANGELOG_FILE, addBumpEntry(readFileSync(CHANGELOG_FILE, "utf8"), entry));
}

async function main(argv) {
  const flags = new Set(argv);
  for (const flag of flags) if (flag !== "--apply" && flag !== "--json") throw new Error(USAGE);
  const json = flags.has("--json");
  const now = new Date();
  const current = readJson(join(root, "package.json")).dependencies[PI_PACKAGE];
  const found = findTarget(current, now);
  const pi = found ? { current, target: found.version, publishedAt: found.publishedAt } : null;
  const tools = await findToolTargets(now);
  const plan = planBump({ pi, tools });

  if (plan && flags.has("--apply")) await applyBump({ pi, tools }, now);

  const result = {
    current,
    target: pi?.target ?? null,
    publishedAt: pi?.publishedAt ?? null,
    tools,
    branch: plan?.branch ?? null,
    key: plan?.key ?? null,
    title: plan?.title ?? null,
    lines: plan?.lines ?? [],
    ...(plan ? {} : { reason: "no pi release or bundled tool release newer than the pins has been public for 3 days" }),
  };

  if (json) console.log(JSON.stringify(result));
  else if (plan) console.log(plan.lines.join("\n"));
  else console.log(`${current}: ${result.reason}`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

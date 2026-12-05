import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PI_PACKAGE, coolingOffCutoff, eligibleVersions, nextPatch, pickBumpTarget } from "./lib/pi-bump-core.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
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

/**
 * `--before` makes npm treat every transitive dependency it re-resolves as if the registry stopped at the cutoff, so a
 * freshly published (possibly compromised) transitive release is never pulled in.
 */
function applyBump(target, now) {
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

  npm(["version", nextPatch(readJson(join(root, "package.json")).version), "--no-git-tag-version"]);
}

function main(argv) {
  const flags = new Set(argv);
  for (const flag of flags) if (flag !== "--apply" && flag !== "--json") throw new Error(USAGE);
  const json = flags.has("--json");
  const now = new Date();
  const current = readJson(join(root, "package.json")).dependencies[PI_PACKAGE];
  const found = findTarget(current, now);

  const result = found
    ? { current, target: found.version, publishedAt: found.publishedAt }
    : { current, target: null, reason: "no stable, non-deprecated release newer than the pin has been public for 3 days" };

  if (found && flags.has("--apply")) applyBump(found.version, now);

  if (json) console.log(JSON.stringify(result));
  else if (found) console.log(`${current} -> ${result.target} (published ${result.publishedAt})`);
  else console.log(`${current}: ${result.reason}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

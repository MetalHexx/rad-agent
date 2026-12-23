import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anchorsOf, checkChangelog, dateOf, promote } from "./lib/changelog.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE = join(root, "CHANGELOG.md");
const USAGE = [
  "usage: node scripts/changelog.mjs check [--version <v>]",
  "       node scripts/changelog.mjs promote <version> [--date YYYY-MM-DD]",
].join("\n");

function fail(message) {
  console.error(`changelog: ${message}`);
  process.exit(1);
}

/** Flags that take a value, from `argv`; anything else is a bad argument. */
function flagsOf(argv, allowed) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!allowed.includes(argv[i]) || argv[i + 1] === undefined) fail(`bad argument ${argv[i] ?? ""}\n${USAGE}`);
    flags[argv[i].slice(2)] = argv[i + 1];
  }
  return flags;
}

function check(argv) {
  const { version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version } = flagsOf(argv, ["--version"]);
  const problems = checkChangelog(readFileSync(FILE, "utf8"), {
    version,
    exists: (path) => existsSync(join(root, path)),
    anchors: (path) => anchorsOf(readFileSync(join(root, path), "utf8")),
  });
  if (problems.length > 0) fail(`CHANGELOG.md has ${problems.length} problem(s):\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
  console.log(`CHANGELOG.md is sound, and ${version} has a dated entry`);
}

function datePromoted(argv) {
  const [version, ...rest] = argv;
  if (!version || version.startsWith("--")) fail(USAGE);
  const { date = dateOf(new Date()) } = flagsOf(rest, ["--date"]);
  writeFileSync(FILE, promote(readFileSync(FILE, "utf8"), version, date));
  console.log(`Dated [Unreleased] as ${version} (${date}).`);
}

try {
  const [command, ...argv] = process.argv.slice(2);
  if (command === "check") check(argv);
  else if (command === "promote") datePromoted(argv);
  else fail(USAGE);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

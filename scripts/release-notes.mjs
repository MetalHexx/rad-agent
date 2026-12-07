import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const PI_REPOSITORY_URL = "https://github.com/earendil-works/pi";
const USAGE = "usage: node scripts/release-notes.mjs --version <v> --pi <v> --previous <tag|none> --repo <owner/repo>";

/**
 * Renders a release's notes: the pinned pi version, the change list, install and rollback commands, and a pointer to
 * `SHA256SUMS`. `previous` is the prior version (a leading `v` is ignored) or undefined for a first release.
 */
export function renderNotes({ name, command = "rad-agent", version, pi, previous, commits, repo }) {
  const releasesUrl = `https://github.com/${repo}/releases`;
  const previousVersion = previous ? previous.replace(/^v/, "") : undefined;
  const empty = previousVersion ? "- No changes since the previous release." : "- Initial release.";
  const changes = commits.length > 0 ? commits.join("\n") : empty;
  const rollback = previousVersion
    ? ["To roll back to the previous release:", "", "```sh", `${command} update ${previousVersion}`, "```"]
    : ["This is the first release, so there is nothing to roll back to yet."];

  return [
    `# ${name} ${version}`,
    "",
    `Pins pi **${pi}** ([pi changelog](${PI_REPOSITORY_URL})).`,
    "",
    "## Changes",
    "",
    changes,
    "",
    "## Install",
    "",
    "macOS and Linux:",
    "",
    "```sh",
    `curl -fsSL ${releasesUrl}/latest/download/install.sh | sh`,
    "```",
    "",
    "Windows (PowerShell):",
    "",
    "```powershell",
    `irm ${releasesUrl}/latest/download/install.ps1 | iex`,
    "```",
    "",
    `Already installed? Run \`${command} update\`.`,
    "",
    "## Roll back",
    "",
    ...rollback,
    "",
    "## Verify",
    "",
    "`SHA256SUMS` lists the checksum of every archive in this release.",
    "",
  ].join("\n");
}

function fail(message) {
  console.error(`release-notes: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!["--version", "--pi", "--previous", "--repo"].includes(flag) || value === undefined) fail(`bad argument ${flag ?? ""}\n${USAGE}`);
    options[flag.slice(2)] = value;
  }
  for (const required of ["version", "pi", "previous", "repo"]) if (!options[required]) fail(`missing --${required}\n${USAGE}`);
  return options;
}

function collectCommits(previous, version) {
  if (previous === undefined) return [];
  const result = spawnSync("git", ["log", "--pretty=format:- %s (%h)", `${previous}..v${version}`], { cwd: root, encoding: "utf8" });
  if (result.error || result.status !== 0) fail(`git log ${previous}..v${version} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout.split("\n").filter(Boolean);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const options = parseArgs(process.argv.slice(2));
  const product = JSON.parse(readFileSync(join(root, "product.json"), "utf8"));
  const previous = options.previous === "none" ? undefined : options.previous;
  process.stdout.write(
    renderNotes({
      name: product.name,
      command: product.command,
      version: options.version,
      pi: options.pi,
      previous,
      commits: collectCommits(previous, options.version),
      repo: options.repo,
    }),
  );
}

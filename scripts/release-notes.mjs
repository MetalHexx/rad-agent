import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { absolutize, entryFor } from "./lib/changelog.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const PI_REPOSITORY_URL = "https://github.com/earendil-works/pi";
const USAGE = "usage: node scripts/release-notes.mjs --version <v> --pi <v> --previous <tag|none> --repo <owner/repo> [--ref <tag>]";

/**
 * Renders a release's notes: the changelog entry for the version, the pinned pi version, install and rollback commands,
 * and a pointer to `SHA256SUMS`. `entry` is the entry's body from `CHANGELOG.md`; its relative links and images are
 * pinned to `ref` (default `v<version>`) so they work on the release page. `previous` is the prior version (a leading
 * `v` is ignored) or undefined for a first release. No title: the release is already named.
 */
export function renderNotes({ command = "rad-agent", version, pi, previous, entry, repo, ref = `v${version}` }) {
  const releasesUrl = `https://github.com/${repo}/releases`;
  const previousVersion = previous ? previous.replace(/^v/, "") : undefined;
  const rollback = previousVersion
    ? ["To roll back to the previous release:", "", "```sh", `${command} update ${previousVersion}`, "```"]
    : ["This is the first release, so there is nothing to roll back to yet."];

  return [
    absolutize(entry, { repo, ref }),
    "",
    `Pins pi **${pi}** ([pi changelog](${PI_REPOSITORY_URL})).`,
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
    if (!["--version", "--pi", "--previous", "--repo", "--ref"].includes(flag) || value === undefined) fail(`bad argument ${flag ?? ""}\n${USAGE}`);
    options[flag.slice(2)] = value;
  }
  for (const required of ["version", "pi", "previous", "repo"]) if (!options[required]) fail(`missing --${required}\n${USAGE}`);
  return options;
}

/** The dated entry for `version` in this repo's `CHANGELOG.md`; a release with none stops here, with the fix. */
function changelogEntry(version) {
  const found = entryFor(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version);
  if (!found?.date || !found.body) {
    fail(`CHANGELOG.md has no dated entry for ${version}. Write it under [Unreleased], then run: node scripts/changelog.mjs promote ${version}`);
  }
  return found.body;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const options = parseArgs(process.argv.slice(2));
  const product = JSON.parse(readFileSync(join(root, "product.json"), "utf8"));
  process.stdout.write(
    renderNotes({
      command: product.command,
      version: options.version,
      pi: options.pi,
      previous: options.previous === "none" ? undefined : options.previous,
      entry: changelogEntry(options.version),
      repo: options.repo,
      ref: options.ref,
    }),
  );
}

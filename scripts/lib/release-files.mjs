/**
 * Pure helpers for the release packager. Nothing here imports `dist/`: names and targets arrive as
 * parameters so the unit tests run on a clean checkout without a build.
 */

/** Files copied from the repo root into every build's `app/` folder, next to `dist/`. */
export const APP_FILES = ["package.json", "package-lock.json", "product.json", "brand.json"];

const NODE_PLATFORM = { linux: "linux", darwin: "darwin", windows: "win" };

/** The Node.js archive file name for a target id such as `windows-x64`, at Node `version`. */
export function nodeArchiveName(version, target) {
  const [os, arch] = target.split("-");
  const platform = NODE_PLATFORM[os];
  if (!platform || !arch) throw new Error(`unsupported target: ${target}`);
  return `node-v${version}-${platform}-${arch}.${os === "windows" ? "zip" : "tar.gz"}`;
}

export function nodeDownloadUrl(version, file) {
  return `https://nodejs.org/dist/v${version}/${file}`;
}

/** `sha256sum -c` compatible text: `<hex>  <file>` per line, sorted by file name, LF endings. */
export function sha256SumsText(entries) {
  return [...entries]
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .map((entry) => `${entry.sha256}  ${entry.file}\n`)
    .join("");
}

/**
 * The `release.json` object. `version` is deliberately the first key: the POSIX installer reads it with `sed`.
 * `assets` is a list of `{ target, file, sha256 }`, keyed by target in the result.
 */
export function releaseJson({ version, name, pi, node, commit, assets }) {
  const byTarget = {};
  for (const asset of [...assets].sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0))) {
    byTarget[asset.target] = { file: asset.file, sha256: asset.sha256 };
  }
  return { version, name, pi, node, commit, assets: byTarget };
}

export function releaseJsonText(input) {
  return `${JSON.stringify(releaseJson(input), null, 2)}\n`;
}

const UNIX_PREAMBLE = `#!/bin/sh
here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 1
`;

/** `bin/<command>`: runs the app's CLI with the bundled Node, independent of PATH. */
export function unixLauncher() {
  return `${UNIX_PREAMBLE}exec "$here/node/bin/node" "$here/app/dist/cli.js" "$@"\n`;
}

/** `bin/npm`: runs the bundled npm with the bundled Node, never the user's `node`. */
export function unixNpmWrapper() {
  return `${UNIX_PREAMBLE}exec "$here/node/bin/node" "$here/node/lib/node_modules/npm/bin/npm-cli.js" "$@"\n`;
}

/** `bin\<command>.cmd`, with CRLF line endings. */
export function windowsLauncher() {
  return ['@echo off', '"%~dp0..\\node\\node.exe" "%~dp0..\\app\\dist\\cli.js" %*', ""].join("\r\n");
}

/**
 * Names of production lockfile packages (dev-only ones are omitted from the build) that declare `os` or `cpu`
 * constraints, which would need per-target installs.
 */
export function findPlatformSpecificPackages(lock) {
  return Object.entries(lock.packages ?? {})
    .filter(([key, pkg]) => key !== "" && pkg.dev !== true && (pkg.os !== undefined || pkg.cpu !== undefined))
    .map(([key]) => key);
}

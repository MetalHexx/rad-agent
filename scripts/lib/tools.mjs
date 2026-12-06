/**
 * The command-line tools every build carries next to Node, so pi never downloads them on first launch.
 * Pure data and string helpers shared by the packager and the bump script; nothing here touches the network.
 *
 * Linux builds use the statically linked musl archives, which run on any distribution regardless of its libc.
 */

/** The archive's target triple for each build target. */
export const TOOL_TRIPLES = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "windows-x64": "x86_64-pc-windows-msvc",
  "windows-arm64": "aarch64-pc-windows-msvc",
};

/**
 * `repo` is the GitHub repository whose releases carry the archives. `tag` and `asset` say how that repository
 * names a release and its archives, so a pin needs only a version.
 */
export const TOOLS = {
  rg: {
    name: "ripgrep",
    repo: "BurntSushi/ripgrep",
    tag: (version) => version,
    asset: (version, triple, extension) => `ripgrep-${version}-${triple}.${extension}`,
  },
  fd: {
    name: "fd",
    repo: "sharkdp/fd",
    tag: (version) => `v${version}`,
    asset: (version, triple, extension) => `fd-v${version}-${triple}.${extension}`,
  },
};

export const TOOL_IDS = Object.keys(TOOLS);

/** Files in an archive that must travel with the binary: the licence texts. */
export const LICENSE_FILE = /^(LICENSE|COPYING|UNLICENSE|NOTICE)/i;

function definition(tool) {
  const def = TOOLS[tool];
  if (!def) throw new Error(`unknown tool: ${tool}`);
  return def;
}

/** The release archive for `tool` at `version`, for a target id such as `windows-x64`. */
export function toolArchiveName(tool, version, target) {
  const triple = TOOL_TRIPLES[target];
  if (!triple) throw new Error(`unsupported target: ${target}`);
  return definition(tool).asset(version, triple, target.startsWith("windows-") ? "zip" : "tar.gz");
}

/** The git tag of `tool`'s release at `version`. */
export function toolTag(tool, version) {
  return definition(tool).tag(version);
}

export function toolDownloadUrl(tool, version, file) {
  const def = definition(tool);
  return `https://github.com/${def.repo}/releases/download/${def.tag(version)}/${file}`;
}

/** The executable's file name inside an archive and inside a build: `rg`, or `rg.exe` for a Windows target. */
export function toolBinaryName(tool, target) {
  definition(tool);
  return target.startsWith("windows-") ? `${tool}.exe` : tool;
}

const HEX_64 = /^[0-9a-f]{64}$/;

/**
 * Checks the shape of `build/tools.json`: for every tool a version and, for every target, the SHA-256 of its archive.
 * Returns the parsed pins; throws a message naming the first problem.
 */
export function parseToolsPin(value) {
  const pins = {};
  for (const tool of TOOL_IDS) {
    const entry = value?.[tool];
    if (!entry || typeof entry.version !== "string" || !/^\d+\.\d+\.\d+$/.test(entry.version)) {
      throw new Error(`build/tools.json: ${tool}.version must be an exact x.y.z version`);
    }
    const sha256 = {};
    for (const target of Object.keys(TOOL_TRIPLES)) {
      const file = toolArchiveName(tool, entry.version, target);
      const hash = entry.sha256?.[file];
      if (typeof hash !== "string" || !HEX_64.test(hash)) {
        throw new Error(`build/tools.json: ${tool}.sha256 has no valid SHA-256 for ${file}`);
      }
      sha256[file] = hash;
    }
    const extra = Object.keys(entry.sha256 ?? {}).filter((file) => !(file in sha256));
    if (extra.length > 0) throw new Error(`build/tools.json: ${tool}.sha256 has entries for no target: ${extra.join(", ")}`);
    pins[tool] = { version: entry.version, sha256 };
  }
  return pins;
}

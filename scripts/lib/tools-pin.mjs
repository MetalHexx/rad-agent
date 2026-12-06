/**
 * The parts of pinning the bundled tools that talk to GitHub: reading a tool's releases, and downloading each
 * target's archive to record its SHA-256. The fetch function is a parameter so a test can stand in for the network.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  TOOLS,
  TOOL_IDS,
  TOOL_TRIPLES,
  parseToolsPin,
  toolArchiveName,
  toolDownloadUrl,
  toolTag,
} from "./tools.mjs";

/** A tool's recent GitHub releases, newest first. A token is optional and only raises GitHub's rate limit. */
export async function fetchReleases(tool, { token, fetchImpl = fetch } = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "rad-agent-tools-bump",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const url = `https://api.github.com/repos/${TOOLS[tool].repo}/releases?per_page=30`;
  const response = await fetchImpl(url, { headers });
  if (!response.ok) throw new Error(`reading the ${tool} releases from ${url} failed: HTTP ${response.status}`);
  return await response.json();
}

async function sha256OfUrl(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`download of ${url} failed: HTTP ${response.status}`);
  const hash = createHash("sha256");
  for await (const chunk of response.body) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Downloads `tool` at `version` for every target and returns its pin: the version and each archive's SHA-256.
 * When GitHub lists a digest for an archive (`digests`, by file name), the download must match it, so a corrupted
 * or tampered download is caught while pinning rather than later.
 */
export async function pinTool(tool, version, { digests = {}, fetchImpl = fetch, log = () => {} } = {}) {
  const sha256 = {};
  for (const target of Object.keys(TOOL_TRIPLES)) {
    const file = toolArchiveName(tool, version, target);
    log(`pinning ${file}`);
    const actual = await sha256OfUrl(toolDownloadUrl(tool, version, file), fetchImpl);
    const listed = digests[file];
    if (listed && listed !== actual) {
      throw new Error(`${file}: the download hashes to ${actual} but GitHub lists ${listed}`);
    }
    sha256[file] = actual;
  }
  return { version, sha256 };
}

/**
 * Moves the pins in `file` (`build/tools.json`) to `versions` (`{ rg: "16.0.0" }`), leaving tools not named as they
 * are. Each named tool is downloaded and hashed for every target; the file is written only when all of them succeed
 * and the result passes the same check the build applies.
 */
export async function repinTools(file, versions, { token, fetchImpl = fetch, log = () => {} } = {}) {
  let pins = {};
  if (existsSync(file)) pins = JSON.parse(readFileSync(file, "utf8"));
  for (const [tool, version] of Object.entries(versions)) {
    if (!TOOLS[tool]) throw new Error(`unknown tool: ${tool}`);
    const tag = toolTag(tool, version);
    const release = (await fetchReleases(tool, { token, fetchImpl })).find((candidate) => candidate.tag_name === tag);
    const digests = {};
    for (const asset of release?.assets ?? []) {
      const match = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "");
      if (match) digests[asset.name] = match[1];
    }
    pins[tool] = await pinTool(tool, version, { digests, fetchImpl, log });
  }
  const checked = parseToolsPin(pins);
  const ordered = Object.fromEntries(
    TOOL_IDS.map((tool) => [tool, { version: checked[tool].version, sha256: sortedKeys(checked[tool].sha256) }]),
  );
  writeFileSync(file, `${JSON.stringify(ordered, null, 2)}\n`);
  return ordered;
}

function sortedKeys(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

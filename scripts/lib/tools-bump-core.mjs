/**
 * Pure helpers for bumping the bundled `rg` and `fd` along with pi. Nothing here touches the network: the GitHub
 * release data arrives as a parameter, so the unit tests run without it.
 */
import { COOLING_OFF_MS, compareParsed, parseStable } from "./pi-bump-core.mjs";
import { TOOL_TRIPLES, toolArchiveName } from "./tools.mjs";

/** `16.0.0` and `v10.5.2` both give `x.y.z`. Anything else (a nightly, a release candidate) gives undefined. */
export function versionFromTag(tag) {
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(tag ?? "")?.[1];
  return version && parseStable(version) ? version : undefined;
}

/** `sha256:<hex>` as GitHub lists an asset's digest, or undefined. */
function digestOf(asset) {
  const match = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "");
  return match?.[1];
}

/**
 * The release to move a tool to: the highest stable version newer than `current` that was published at least the
 * cooling-off period ago and carries an archive for every build target. A draft or prerelease never counts, and a
 * newer release missing a target (a release still uploading its assets) is passed over for an older complete one.
 *
 * @param {{
 *   tool: "rg" | "fd",
 *   current: string,
 *   releases: Array<{ tag_name: string, draft?: boolean, prerelease?: boolean, published_at?: string, assets?: Array<{ name: string, digest?: string }> }>,
 *   now: Date,
 * }} input
 * @returns {{ version: string, publishedAt: string, digests: Record<string, string> } | undefined}
 */
export function pickToolTarget({ tool, current, releases, now }) {
  const currentParsed = parseStable(current);
  if (!currentParsed) throw new Error(`the current ${tool} pin is not an exact stable version: ${current}`);

  const candidates = [];
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    const version = versionFromTag(release.tag_name);
    const parsed = version && parseStable(version);
    if (!version || !parsed || compareParsed(parsed, currentParsed) <= 0) continue;
    const published = Date.parse(release.published_at ?? "");
    if (!Number.isFinite(published) || now.getTime() - published < COOLING_OFF_MS) continue;

    const byName = new Map((release.assets ?? []).map((asset) => [asset.name, asset]));
    const digests = {};
    let complete = true;
    for (const target of Object.keys(TOOL_TRIPLES)) {
      const file = toolArchiveName(tool, version, target);
      const asset = byName.get(file);
      if (!asset) {
        complete = false;
        break;
      }
      const digest = digestOf(asset);
      if (digest) digests[file] = digest;
    }
    if (complete) candidates.push({ version, parsed, publishedAt: release.published_at, digests });
  }

  candidates.sort((a, b) => compareParsed(b.parsed, a.parsed));
  const best = candidates[0];
  return best && { version: best.version, publishedAt: best.publishedAt, digests: best.digests };
}

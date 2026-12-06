/**
 * Pure helpers for the automated pi bump. Nothing here touches npm or the network: the registry data arrives as
 * parameters so the unit tests run without either.
 */

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
export const COOLING_OFF_MS = 3 * 24 * 60 * 60 * 1000;

const STABLE_SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** The `[major, minor, patch]` of a stable `x.y.z` version, or undefined for a prerelease or anything else. */
export function parseStable(version) {
  const match = STABLE_SEMVER.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compareParsed(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Versions that could be bumped to, highest semver first: published (in `versions`), stable, newer than `current`
 * and public for at least the cooling-off period. Deprecation is not considered here.
 *
 * @param {{ current: string, versions: string[], time: Record<string, string>, now: Date }} input
 * @returns {string[]}
 */
export function eligibleVersions({ current, versions, time, now }) {
  const currentParsed = parseStable(current);
  if (!currentParsed) throw new Error(`the current pin is not an exact stable version: ${current}`);
  return versions
    .map((version) => ({ version, parsed: parseStable(version) }))
    .filter(({ version, parsed }) => {
      if (!parsed || compareParsed(parsed, currentParsed) <= 0) return false;
      const published = Date.parse(time[version] ?? "");
      return Number.isFinite(published) && now.getTime() - published >= COOLING_OFF_MS;
    })
    .sort((a, b) => compareParsed(b.parsed, a.parsed))
    .map(({ version }) => version);
}

/**
 * The version to bump to: the highest semver among the eligible versions that is not deprecated. A backport published
 * later never wins over a higher version.
 *
 * @param {{ current: string, versions: string[], time: Record<string, string>, deprecated: Record<string, string|undefined>, now: Date }} input
 * @returns {{ version: string, publishedAt: string } | undefined}
 */
export function pickBumpTarget(input) {
  const version = eligibleVersions(input).find((candidate) => !input.deprecated[candidate]);
  return version ? { version, publishedAt: input.time[version] } : undefined;
}

/** `0.1.3` becomes `0.1.4`. */
export function nextPatch(version) {
  const parsed = parseStable(version);
  if (!parsed) throw new Error(`not an exact stable version: ${version}`);
  return `${parsed[0]}.${parsed[1]}.${parsed[2] + 1}`;
}

/** The ISO timestamp the cooling-off period reaches back to, used as npm's `--before`. */
export function coolingOffCutoff(now) {
  return new Date(now.getTime() - COOLING_OFF_MS).toISOString();
}

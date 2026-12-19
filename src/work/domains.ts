import { loadRepoRegistrySettings } from "../registry/settings.js";
import { readCopy, registryFiles } from "../registry/store.js";
import { sanitizeText } from "../github/text.js";

/** The most product areas named in the agent's instructions. */
export const MAX_LISTED = 40;
const MAX_CLOSE = 3;

/** The product areas (domains) of the connected registry's local copy, sorted; undefined when none is connected or the copy can't be read. Never fetches. */
export function registryDomains(dir: string): string[] | undefined {
  try {
    if (loadRepoRegistrySettings(dir).settings.registry === undefined) return undefined;
    const copy = readCopy(registryFiles(dir));
    if (copy.kind !== "ok") return undefined;
    return [...copy.registry.groups.values()]
      .filter((group) => group.kind === "domain")
      .map((group) => group.name)
      .sort();
  } catch {
    return undefined;
  }
}

/** The product areas as the instructions list them: at most forty, one line. */
export function productAreasText(names: readonly string[]): string {
  const shown = names.slice(0, MAX_LISTED).map((name) => sanitizeText(name, 100));
  const more = names.length > shown.length ? `, and ${names.length - shown.length} more` : "";
  return `Product areas the team uses (use only these names for domains): ${shown.join(", ")}${more}.`;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** The known names nearest to `name`: ones that contain it or are contained in it, then ones a couple of letters away. */
function closeTo(name: string, known: readonly string[]): string[] {
  const wanted = name.toLowerCase();
  return known
    .map((candidate) => {
      const lower = candidate.toLowerCase();
      const near = wanted.length >= 3 && (lower.includes(wanted) || wanted.includes(lower));
      return { candidate, rank: near ? 0 : distance(wanted, lower) <= 2 ? 1 : 2 };
    })
    .filter((entry) => entry.rank < 2)
    .sort((a, b) => a.rank - b.rank || (a.candidate < b.candidate ? -1 : 1))
    .slice(0, MAX_CLOSE)
    .map((entry) => entry.candidate);
}

/** Domains matched to the registry's names ignoring case, and the ones it doesn't know with the names closest to them. */
export function checkDomains(given: readonly string[], known: readonly string[]): { domains: string[]; unknown: Array<{ name: string; close: string[] }> } {
  const domains: string[] = [];
  const unknown: Array<{ name: string; close: string[] }> = [];
  for (const entry of given) {
    const name = entry.trim();
    if (name === "") continue;
    const match = known.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    if (match === undefined) unknown.push({ name, close: closeTo(name, known) });
    else if (!domains.includes(match)) domains.push(match);
  }
  return { domains, unknown };
}

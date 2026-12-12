import type { RefreshOutcome, RefreshProblem } from "./refresh.js";
import type { SyncSuccessNotice } from "./settings.js";
import { sanitizeRegistryText } from "./text.js";
import { indexRegistry } from "./tree.js";
import type { Registry } from "./model.js";

export interface Notice {
  level: "info" | "error";
  text: string;
}

const CONTROL = /[\p{Cc}\p{Cf}]/gu;
const NAMES_PER_DOMAIN = 3;
const MAX_NAME = 200;
const MAX_WORD = 60;
const CLASH_NAMES = 3;

const PROBLEM_WORDS: Record<RefreshProblem, string> = {
  unreachable: "couldn't reach GitHub",
  access: "access refused: set GH_TOKEN or run gh auth login",
  "not-found": "registry repo not found or no access: set GH_TOKEN or run gh auth login",
  "bad-response": "GitHub answered with an error",
  invalid: "the published file is invalid",
  write: "couldn't save the copy",
  "too-new": "the registry needs a newer version",
};

/** The fixed few words for a refresh problem, shared by notices, the status line and the not-available answer. */
export function refreshProblemWords(problem: RefreshProblem): string {
  return PROBLEM_WORDS[problem];
}

const notice = (level: Notice["level"], text: string): Notice => ({ level, text: text.replace(CONTROL, "") });

/** Names of repos in `registry` that `previous` did not have, grouped under the near domain that owns them. */
function newRepos(previous: Registry, registry: Registry, near: ReadonlySet<string>): { byDomain: Map<string, string[]>; elsewhere: number } {
  const nearLower = new Set([...near].map((name) => name.toLowerCase()));
  const index = indexRegistry(registry);
  const byDomain = new Map<string, string[]>();
  let elsewhere = 0;
  for (const repo of registry.repos.values()) {
    if (previous.repos.has(repo.name)) continue;
    const domain = index.ownerDomain(repo.name);
    if (domain && nearLower.has(domain.name.toLowerCase())) {
      const names = byDomain.get(domain.name) ?? [];
      names.push(repo.name);
      byDomain.set(domain.name, names);
    } else {
      elsewhere += 1;
    }
  }
  return { byDomain, elsewhere };
}

function nearText(previous: Registry | undefined, registry: Registry, near: ReadonlySet<string>): string {
  const plain = "Repo registry updated";
  if (!previous) return plain;
  const { byDomain, elsewhere } = newRepos(previous, registry, near);
  const parts: string[] = [];
  for (const domain of [...byDomain.keys()].sort()) {
    const names = byDomain.get(domain)!.sort();
    const shown = names.slice(0, NAMES_PER_DOMAIN).map((name) => sanitizeRegistryText(name, MAX_NAME));
    if (names.length > shown.length) shown.push(`+${names.length - shown.length}`);
    parts.push(`${names.length} new in ${sanitizeRegistryText(domain, MAX_NAME)} (${shown.join(", ")})`);
  }
  if (parts.length === 0) return plain;
  if (elsewhere > 0) parts.push(`${elsewhere} elsewhere`);
  return `${plain}: ${parts.join("; ")}`;
}

/**
 * The notice a refresh outcome earns, by the person's `syncSuccessNotice`. Text holds only fixed words and validated
 * registry names and dates, never a failure's `detail`. An unchanged copy earns none.
 */
export function refreshNotice(
  outcome: RefreshOutcome,
  o: { mode: SyncSuccessNotice; nearDomains: ReadonlySet<string>; productName: string; copyDate?: string },
): Notice | undefined {
  if (outcome.kind === "unchanged") return undefined;
  if (outcome.kind === "updated") {
    if (o.mode === "off") return undefined;
    if (o.mode === "updated") return notice("info", "Repo registry updated");
    return notice("info", nearText(outcome.previous, outcome.registry, o.nearDomains));
  }

  const date = o.copyDate === undefined ? undefined : sanitizeRegistryText(o.copyDate, MAX_WORD);
  const using = date ? `using the copy from ${date}` : "using the saved copy";
  const product = sanitizeRegistryText(o.productName, MAX_WORD);
  if (outcome.problem === "too-new") {
    const version = outcome.schemaVersion === undefined ? "" : ` (schema version ${Number(outcome.schemaVersion)})`;
    return notice("error", `Repo registry needs a newer ${product}${version}${outcome.kept ? `; ${using}` : ""}.`);
  }
  const words = refreshProblemWords(outcome.problem);
  return notice(
    "error",
    outcome.kept ? `Repo registry refresh failed (${words}); ${using}.` : `Repo registry is not available yet (${words}).`,
  );
}

/** One error line for the settings problems found at startup, or `undefined` when there are none. */
export function settingsNotice(problems: string[]): Notice | undefined {
  if (problems.length === 0) return undefined;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : "";
  return notice("error", `Repo registry settings: ${problems[0]}${more}`);
}

/** Said when the local copy cannot be read back. */
export function damagedCopyNotice(): Notice {
  return notice("error", "Repo registry copy is damaged; the next refresh will replace it.");
}

/**
 * Said when the registry the person typed in `/repo-registry` could not be connected: it names that registry, says
 * nothing was changed, and names the one still in use. The problem's words hold a colon of their own, so they go in
 * parentheses.
 */
export function connectFailedNotice(registry: string, problem: RefreshProblem, o: { current?: string } = {}): Notice {
  const tried = sanitizeRegistryText(registry, MAX_NAME);
  const using = o.current === undefined ? "" : `; still using ${sanitizeRegistryText(o.current, MAX_NAME)}`;
  return notice("error", `Couldn't connect ${tried} (${refreshProblemWords(problem)}). Nothing was changed${using}.`);
}

/** Said when `registry.personal.json` cannot be read; the shared registry still works without it. */
export function personalUnreadableNotice(): Notice {
  return notice("error", "Repo registry personal entries could not be read; they are left out until the file is fixed.");
}

/** Said when personal entries are left out because the shared registry already has the same name or GitHub repo. */
export function clashNotice(clashes: ReadonlyArray<{ name: string }>): Notice | undefined {
  if (clashes.length === 0) return undefined;
  const shown = clashes.slice(0, CLASH_NAMES).map((clash) => sanitizeRegistryText(clash.name, MAX_NAME));
  const more = clashes.length > CLASH_NAMES ? ` +${clashes.length - CLASH_NAMES}` : "";
  return notice(
    "info",
    `Repo registry: ${clashes.length} personal ${clashes.length === 1 ? "entry is" : "entries are"} hidden because the shared registry has the same name or GitHub repo: ${shown.join(", ")}${more}`,
  );
}

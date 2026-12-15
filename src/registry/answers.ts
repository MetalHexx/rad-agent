import { bindingStatus, type BindingsFile, type BindingStatus } from "./bindings.js";
import { computeImpact } from "./impact.js";
import type { GroupEntry, RepoEntry } from "./model.js";
import { pullUrl } from "./personal.js";
import type { RegistryIndex } from "./tree.js";
import { LISTED_DESCRIPTION, dataBlock, footer, quoteRegistryText, safeDisplayPath, sanitizeRegistryText } from "./text.js";

/** The fixed bounds on every answer, so an answer's size never grows with the registry. */
export const ANSWER_CAPS = {
  browsePage: 20,
  umbrellas: 10,
  domainsPerUmbrella: 15,
  searchResults: 8,
  impactPerTier: 15,
  description: LISTED_DESCRIPTION,
  /** Cap for one repo's own answer (`show`), where the agent needs the whole description to act on it. */
  fullDescription: 1000,
} as const;

/** How current the registry copy is. `copyDate` is `YYYY-MM-DD`, from the copy's `meta.generated_at`. */
export type Freshness = { kind: "current"; copyDate: string } | { kind: "refresh-failed"; copyDate: string };

export interface AnswerContext {
  index: RegistryIndex;
  bindings: BindingsFile;
  freshness: Freshness;
  /**
   * Whether `registry.local.json` exists. It is only written by the first bind, so without it no repo has ever been
   * bound on this machine and setup has not been done; with it, a repo without an entry just has no recorded location.
   */
  setupDone: boolean;
  /** The connected registry as `owner/name`; lets a pending personal entry say which pull request to check. */
  registry?: string;
}

// Identifiers are cut no lower than the maximum `parseRegistry` accepts, so a shown name can always be looked up
// again with show, impact or bind. Free strings are cut short.
const MAX_NAME = 200;
const MAX_GITHUB = 140;
const MAX_LONG_IDENTIFIER = 300;
const MAX_FREE = 100;
const MAX_REASON = 120;

const name = (text: string): string => sanitizeRegistryText(text, MAX_NAME);
const description = (text: string): string => sanitizeRegistryText(text, ANSWER_CAPS.description);
const fullDescription = (text: string): string => sanitizeRegistryText(text, ANSWER_CAPS.fullDescription);
const free = (text: string): string => sanitizeRegistryText(text, MAX_FREE);
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The personal words of an entry: none for a shared one, `personal` or `personal, pending` for a personal one. */
const personalTags = (entry: RepoEntry | GroupEntry): string[] =>
  entry.personal === undefined ? [] : entry.personal.pending === undefined ? ["personal"] : ["personal", "pending"];

/** ` (personal)` or ` (personal, pending)` to put after a name; empty for a shared entry. */
export const mark = (entry: RepoEntry | GroupEntry | undefined): string => {
  if (entry === undefined) return "";
  const tags = personalTags(entry);
  return tags.length === 0 ? "" : ` (${tags.join(", ")})`;
};

/** Said once, outside the data block, when a listed entry is waiting on a pull request. */
const pendingNote = (entries: Array<RepoEntry | GroupEntry>): string[] =>
  entries.some((entry) => entry.personal?.pending !== undefined)
    ? ["Some entries are waiting on pull requests; repo_registry_show names each one."]
    : [];

/** What sets a group apart: a kind other than `domain` and a lifecycle other than `active`. */
const tags = (group: GroupEntry): string[] => [
  ...(group.kind === "domain" ? [] : [free(group.kind)]),
  ...(group.lifecycle === "active" ? [] : [free(group.lifecycle)]),
];

/** The repos a group lists itself, by canonical name and sorted; dangling names are skipped. */
function membersOf(index: RegistryIndex, group: GroupEntry): RepoEntry[] {
  const found = new Map<string, RepoEntry>();
  for (const member of group.members) {
    const repo = index.repo(member);
    if (repo) found.set(repo.name, repo);
  }
  return [...found.values()].sort((a, b) => byName(a.name, b.name));
}

function compose(ctx: AnswerContext, o: { data: string[]; after?: string[]; shown: number; total: number; next: string }): string {
  const closing = footer({ shown: o.shown, total: o.total, freshness: ctx.freshness, next: o.next });
  return [dataBlock(o.data), ...(o.after ?? []), closing].join("\n");
}

const unknownRepo = (input: string): string =>
  `No repo named ${quoteRegistryText(input, MAX_FREE)} in the registry. Try repo_registry_search.`;

interface Page<T> {
  items: T[];
  page: number;
  pages: number;
  pastEnd: boolean;
}

function pageOf<T>(items: T[], size: number, requested: number | undefined): Page<T> {
  const page = typeof requested === "number" && Number.isFinite(requested) && requested >= 1 ? Math.floor(requested) : 1;
  const pages = Math.max(1, Math.ceil(items.length / size));
  return { items: items.slice((page - 1) * size, page * size), page, pages, pastEnd: page > pages };
}

function pastEnd(ctx: AnswerContext, label: string, paged: Page<unknown>, total: number): string {
  const lines = [
    `Page ${paged.page} is past the end of ${label}. The last page is ${paged.pages}.`,
    footer({ shown: 0, total, freshness: ctx.freshness, next: `repo_registry_browse with page ${paged.pages}` }),
  ];
  return lines.join("\n");
}

const nextPageHint = (paged: Page<unknown>): string =>
  paged.page < paged.pages ? `; for more, repo_registry_browse again with page ${paged.page + 1}` : "";

function browseUmbrellas(ctx: AnswerContext, requestedPage: number | undefined): string {
  const { index } = ctx;
  const umbrellas = index.umbrellas();
  const paged = pageOf(umbrellas, ANSWER_CAPS.umbrellas, requestedPage);
  if (paged.pastEnd) return pastEnd(ctx, "the umbrellas", paged, umbrellas.length);
  const data = paged.items.map((umbrella) => {
    const stats = index.umbrellaStats(umbrella.name);
    const domains = index.domainsUnder(umbrella.name);
    const listed = domains
      .slice(0, ANSWER_CAPS.domainsPerUmbrella)
      .map((domain) => `${name(domain.name)}${mark(domain)} (${count(membersOf(index, domain).length, "repo")})`);
    const hidden = domains.length - listed.length;
    const head = `- ${name(umbrella.name)} (${count(stats.domains, "domain")}, ${count(stats.repos, "repo")})`;
    return listed.length === 0 ? head : `${head}: ${[...listed, ...(hidden > 0 ? [`+${hidden} more`] : [])].join(", ")}`;
  });
  if (data.length === 0) data.push("The registry lists no umbrellas.");
  return compose(ctx, {
    data: [`Umbrellas, page ${paged.page} of ${paged.pages}:`, ...data],
    after: pendingNote(paged.items.flatMap((umbrella) => index.domainsUnder(umbrella.name).slice(0, ANSWER_CAPS.domainsPerUmbrella))),
    shown: paged.items.length,
    total: umbrellas.length,
    next: `repo_registry_browse with an umbrella or domain name, or repo_registry_search for part of a name${nextPageHint(paged)}`,
  });
}

function browseUmbrella(ctx: AnswerContext, umbrella: GroupEntry, requestedPage: number | undefined): string {
  const { index } = ctx;
  const domains = index.domainsUnder(umbrella.name);
  const paged = pageOf(domains, ANSWER_CAPS.browsePage, requestedPage);
  if (paged.pastEnd) return pastEnd(ctx, quoteRegistryText(umbrella.name, MAX_NAME), paged, domains.length);
  const lines = paged.items.map((domain) => {
    const facts = [count(membersOf(index, domain).length, "repo"), ...tags(domain)].join(", ");
    return `- ${name(domain.name)}${mark(domain)} (${facts}): ${description(domain.description)}`;
  });
  return compose(ctx, {
    data: [
      `Umbrella ${name(umbrella.name)}: ${description(umbrella.description)}`,
      `Domains, page ${paged.page} of ${paged.pages}:`,
      ...lines,
    ],
    after: pendingNote(paged.items),
    shown: paged.items.length,
    total: domains.length,
    next: `repo_registry_browse with a domain name to list its repos${nextPageHint(paged)}`,
  });
}

function browseDomain(ctx: AnswerContext, domain: GroupEntry, requestedPage: number | undefined): string {
  const repos = membersOf(ctx.index, domain);
  const paged = pageOf(repos, ANSWER_CAPS.browsePage, requestedPage);
  if (paged.pastEnd) return pastEnd(ctx, quoteRegistryText(domain.name, MAX_NAME), paged, repos.length);
  const facts = [count(repos.length, "repo"), ...tags(domain)].join(", ");
  return compose(ctx, {
    data: [
      `Domain ${name(domain.name)}${mark(domain)} (${facts}): ${description(domain.description)}`,
      repos.length === 0 ? "It lists no repos." : `Repos, page ${paged.page} of ${paged.pages}:`,
      ...paged.items.map((repo) => `- ${name(repo.name)}${mark(repo)}: ${description(repo.description)}`),
    ],
    after: pendingNote([...paged.items, ...(domain.personal?.pending ? [domain] : [])]),
    shown: paged.items.length,
    total: repos.length,
    next: `repo_registry_show with a repo name${nextPageHint(paged)}`,
  });
}

/** The registry in steps: no `domain` lists the umbrellas, an umbrella lists its domains, a domain lists its repos. */
export function browseAnswer(ctx: AnswerContext, input: { domain?: string; page?: number }): string {
  const requested = input.domain?.trim();
  if (!requested) return browseUmbrellas(ctx, input.page);
  const group = ctx.index.group(requested);
  if (!group) return `No umbrella or domain named ${quoteRegistryText(requested, MAX_FREE)} in the registry. Try repo_registry_search.`;
  const umbrella = group.parent === undefined && !ctx.index.isDeployable(group) && ctx.index.domainsUnder(group.name).length > 0;
  return umbrella ? browseUmbrella(ctx, group, input.page) : browseDomain(ctx, group, input.page);
}

/** Said when no folder is recorded for a repo and the bindings file does not exist: setup never happened. */
const SETUP_NOT_DONE =
  "No location is recorded for this repo, and repo setup has not been done on this machine (no repo has a recorded location). " +
  "Say so, and offer help: the person can give you the folder and you bind it with repo_registry_bind, or you can clone it. " +
  "The guided setup, 'Set up repos' in /repo-registry, is not built yet. Ask where; do not search their disk unless they ask you to.";

/** Said when the bindings file exists but has no entry for this repo. */
const NO_LOCATION =
  "No location is recorded for this repo on this machine. Ask the person where it is, or offer to clone it with repo_registry_bind. " +
  "Do not search their disk unless they ask you to.";

/** Where a repo is on this machine; `path` is `undefined` when it has none or cannot be shown whole. */
function locationLine(status: BindingStatus, path: string | undefined, setupDone: boolean): string {
  if (status.kind === "bound") {
    return path === undefined ? "On this machine, at a path that cannot be shown here." : `On this machine: "${path}"`;
  }
  if (status.kind === "stale") {
    const why = status.why === "missing" ? "it is gone" : "it holds a different repo";
    return `Bound to ${path === undefined ? "a folder on this machine" : `"${path}"`}, but ${why}. Offer to bind it again with repo_registry_bind.`;
  }
  return setupDone ? NO_LOCATION : SETUP_NOT_DONE;
}

function personalLine(repo: RepoEntry): string[] {
  if (repo.personal === undefined) return [];
  const pending = repo.personal.pending;
  if (pending === undefined) return ["Personal entry: on this machine only."];
  return [`Personal entry, waiting on pull request #${sanitizeRegistryText(String(pending.number), 20)}: ${sanitizeRegistryText(pending.url, MAX_LONG_IDENTIFIER)}`];
}

/** Guidance for a pending entry of the connected registry: the pull request to offer to check. */
function checkLine(ctx: AnswerContext, repo: RepoEntry): string[] {
  const pending = repo.personal?.pending;
  if (pending === undefined || ctx.registry === undefined || pending.url !== pullUrl(ctx.registry, pending.number)) return [];
  const number = sanitizeRegistryText(String(pending.number), 20);
  return [`It is waiting on pull request #${number}. You may offer the person to check it: repo_registry_write with action check and pr ${number}.`];
}

/** One repo: its registry entry, its owner domain, and where it is on this machine. */
export function showAnswer(ctx: AnswerContext, input: { repo: string }): string {
  const { index } = ctx;
  const repo = index.repo(input.repo.trim());
  if (!repo) return unknownRepo(input.repo);
  const owner = index.ownerDomain(repo.name);
  const data = [
    `Repo: ${name(repo.name)}`,
    ...personalLine(repo),
    `GitHub: ${sanitizeRegistryText(repo.github, MAX_GITHUB)}`,
    `Description: ${fullDescription(repo.description)}`,
    `Default branch: ${free(repo.defaultBranch)}`,
    `Remote: ${sanitizeRegistryText(repo.remote, MAX_LONG_IDENTIFIER)}`,
  ];
  if (owner) {
    data.push(`Owner domain: ${name(owner.name)}${mark(owner)} (${free(owner.lifecycle)})`, `Domain description: ${fullDescription(owner.description)}`);
    if (owner.ownerTeam !== undefined) data.push(`Owner team: ${sanitizeRegistryText(owner.ownerTeam, MAX_LONG_IDENTIFIER)}`);
  } else {
    data.push("Owner domain: none; no domain lists this repo.");
  }

  const status = bindingStatus(index, repo.name, ctx.bindings);
  const path = status.kind === "unbound" ? undefined : safeDisplayPath(status.path);
  const place = locationLine(status, path, ctx.setupDone);
  return compose(ctx, {
    data,
    after: [place, ...checkLine(ctx, repo)],
    shown: 1,
    total: 1,
    next:
      status.kind === "bound"
        ? "repo_registry_impact to see what a change to this repo can reach"
        : "repo_registry_bind to record where this repo is, or to clone it",
  });
}

function groupLine(group: GroupEntry): string {
  const marks = tags(group);
  return `- ${name(group.name)}${mark(group)}${marks.length > 0 ? ` (${marks.join(", ")})` : ""}: ${description(group.description)}`;
}

/** Who a change to one repo can reach, in the registry's three tiers, each capped. */
export function impactAnswer(ctx: AnswerContext, input: { repo: string }): string {
  const { index } = ctx;
  const tiers = computeImpact(index, input.repo.trim());
  if (!tiers) return unknownRepo(input.repo);
  const cap = ANSWER_CAPS.impactPerTier;
  const rootName = tiers.owner ? name(index.rootOf(tiers.owner.name).name) : undefined;
  const more = (shown: number, total: number): string[] => (total > shown ? [`+${total - shown} more not shown.`] : []);

  const declaredCount = `Declared users: ${tiers.declared.length}.`;
  const data = [
    tiers.owner
      ? `${declaredCount} Same domain: ${tiers.sameDomain.length}. Other groups under ${rootName}: ${tiers.otherGroups.length}.`
      : `${declaredCount} No domain lists this repo, so there is no same-domain or other-group tier.`,
  ];
  const declared = tiers.declared.slice(0, cap);
  if (declared.length > 0) {
    data.push("Declared users (groups that say they use this repo):", ...declared.map(groupLine), ...more(declared.length, tiers.declared.length));
  }
  const sameDomain = tiers.sameDomain.slice(0, cap);
  if (tiers.owner && sameDomain.length > 0) {
    const hidden = tiers.sameDomain.length - sameDomain.length;
    const listed = [...sameDomain.map((sibling) => `${name(sibling)}${mark(index.repo(sibling))}`), ...(hidden > 0 ? [`+${hidden} more`] : [])];
    data.push(`Same domain (${name(tiers.owner.name)}): ${listed.join(", ")}.`);
  }
  const others = tiers.otherGroups.slice(0, cap);
  if (others.length > 0) {
    data.push(
      `Other groups under ${rootName}, candidates to check rather than a statement of impact:`,
      ...others.map(groupLine),
      ...more(others.length, tiers.otherGroups.length),
    );
  }

  const users = tiers.declared.length;
  const guidance =
    users === 0
      ? []
      : [
          users === 1
            ? `1 group declares it uses ${quoteRegistryText(tiers.repo.name, MAX_NAME)}; check it before calling the change done.`
            : `${users} groups declare they use ${quoteRegistryText(tiers.repo.name, MAX_NAME)}; check them before calling the change done.`,
        ];
  return compose(ctx, {
    data,
    after: guidance,
    shown: declared.length + sameDomain.length + others.length,
    total: tiers.declared.length + tiers.sameDomain.length + tiers.otherGroups.length,
    next: "repo_registry_show with a repo name from these lists, or repo_registry_browse with a group name",
  });
}

interface Hit {
  kind: "repo" | "domain";
  entry: RepoEntry | GroupEntry;
  score: number;
}

const NAME_SCORES = { exact: 100, prefix: 50, contains: 30 } as const;
const DESCRIPTION_SCORE = 10;
const MIN_QUERY = 2;

/** Matches repos and groups by name and description, best first: exact name, prefix, contained name, description. */
export function searchAnswer(ctx: AnswerContext, input: { query: string }): string {
  const query = input.query.trim();
  if ([...query].length < MIN_QUERY) return `Give a search query of at least ${MIN_QUERY} characters.`;
  const needle = query.toLowerCase();
  const has = (text: string): boolean => text.toLowerCase().includes(needle);
  const nameScore = (candidate: string): number => {
    const lowered = candidate.toLowerCase();
    if (lowered === needle) return NAME_SCORES.exact;
    if (lowered.startsWith(needle)) return NAME_SCORES.prefix;
    return lowered.includes(needle) ? NAME_SCORES.contains : 0;
  };

  const hits: Hit[] = [];
  for (const repo of ctx.index.registry.repos.values()) {
    const score = Math.max(nameScore(repo.name), has(repo.github) || has(repo.description) ? DESCRIPTION_SCORE : 0);
    if (score > 0) hits.push({ kind: "repo", entry: repo, score });
  }
  for (const group of ctx.index.registry.groups.values()) {
    const score = Math.max(nameScore(group.name), has(group.description) ? DESCRIPTION_SCORE : 0);
    if (score > 0) hits.push({ kind: "domain", entry: group, score });
  }
  if (hits.length === 0) {
    return `Nothing in the registry matches ${quoteRegistryText(query, MAX_FREE)}. Try a shorter word, or repo_registry_browse.`;
  }
  hits.sort((a, b) => b.score - a.score || byName(a.entry.name, b.entry.name) || byName(a.kind, b.kind));
  const top = hits.slice(0, ANSWER_CAPS.searchResults);
  return compose(ctx, {
    data: top.map((hit) => `- ${name(hit.entry.name)} (${[hit.kind, ...personalTags(hit.entry)].join(", ")}): ${description(hit.entry.description)}`),
    after: pendingNote(top.map((hit) => hit.entry)),
    shown: top.length,
    total: hits.length,
    next: "repo_registry_show with a repo name from the results, or repo_registry_browse with a domain name",
  });
}

/** Said when the registry cannot be used at all. `reason` is a fixed word or two from the caller, never raw text. */
export function notAvailableAnswer(reason: string): string {
  return `The repo registry is not available: ${sanitizeRegistryText(reason, MAX_REASON)}. Carry on without it, and do not guess what it would say.`;
}

/** Said when the folder the agent is in is not in the registry: the one-time offer to add it. */
export function offerLine(identity: string): string {
  return `This repo (${sanitizeRegistryText(identity, MAX_FREE)}) isn't in the registry. You may offer the person, once, to add it with repo_registry_write; don't offer again this session.`;
}

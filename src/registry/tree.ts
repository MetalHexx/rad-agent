import type { GroupEntry, Registry, RepoEntry } from "./model.js";

export interface RegistryIndex {
  readonly registry: Registry;
  repo(name: string): RepoEntry | undefined;
  group(name: string): GroupEntry | undefined;
  repoByGithub(ownerSlashName: string): RepoEntry | undefined;
  /** The one `kind: "domain"` group that lists the repo in `members`. */
  ownerDomain(repo: string): GroupEntry | undefined;
  /** Groups whose `parent` is this one, sorted by name, deployables included. */
  children(group: string): GroupEntry[];
  /** The group, then its parents to the root. Cycle-safe; a deployable parent is passed over. */
  chain(group: string): GroupEntry[];
  /** The last element of `chain`. Throws for a group the registry does not have. */
  rootOf(group: string): GroupEntry;
  /** Repo names: the group's members plus every descendant's members. */
  expand(group: string): ReadonlySet<string>;
  isDeployable(group: GroupEntry): boolean;
  /** Non-deployable groups with no parent, sorted by name. */
  umbrellas(): GroupEntry[];
  /** Non-deployable descendants of the root, excluding the root, sorted by name. */
  domainsUnder(root: string): GroupEntry[];
  /** `domains` counts non-deployable groups that have a parent. */
  stats(): { repos: number; domains: number; umbrellas: number };
  /** `repos` counts distinct members across the root and its descendants. */
  umbrellaStats(root: string): { domains: number; repos: number };
}

const byName = (a: GroupEntry, b: GroupEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const lower = (text: string): string => text.toLowerCase();

/** Indexes a parsed registry for case-insensitive lookups and walks of its group tree. Dangling names are skipped. */
export function indexRegistry(registry: Registry): RegistryIndex {
  const repos = new Map<string, RepoEntry>();
  const reposByGithub = new Map<string, RepoEntry>();
  for (const repo of registry.repos.values()) {
    if (!repos.has(lower(repo.name))) repos.set(lower(repo.name), repo);
    if (!reposByGithub.has(lower(repo.github))) reposByGithub.set(lower(repo.github), repo);
  }
  const groups = new Map<string, GroupEntry>();
  const childrenOf = new Map<string, GroupEntry[]>();
  const ownerDomains = new Map<string, GroupEntry>();
  for (const group of registry.groups.values()) {
    if (!groups.has(lower(group.name))) groups.set(lower(group.name), group);
    if (group.parent !== undefined) {
      const siblings = childrenOf.get(lower(group.parent)) ?? [];
      siblings.push(group);
      childrenOf.set(lower(group.parent), siblings);
    }
    if (group.kind === "domain") {
      for (const member of group.members) if (!ownerDomains.has(lower(member))) ownerDomains.set(lower(member), group);
    }
  }
  for (const siblings of childrenOf.values()) siblings.sort(byName);

  const isDeployable = (group: GroupEntry): boolean => group.kind === "deployable";
  const isUmbrella = (group: GroupEntry): boolean => !isDeployable(group) && group.parent === undefined;
  const children = (name: string): GroupEntry[] => [...(childrenOf.get(lower(name)) ?? [])];

  /** The group and everything below it, each once, so a parent cycle cannot loop. */
  function subtree(name: string): GroupEntry[] {
    const start = groups.get(lower(name));
    if (!start) return [];
    const seen = new Set([lower(start.name)]);
    const found = [start];
    for (let next = 0; next < found.length; next += 1) {
      for (const child of children(found[next]!.name)) {
        if (seen.has(lower(child.name))) continue;
        seen.add(lower(child.name));
        found.push(child);
      }
    }
    return found;
  }

  function chain(name: string): GroupEntry[] {
    const start = groups.get(lower(name));
    if (!start) return [];
    const seen = new Set([lower(start.name)]);
    const path = [start];
    for (let current: GroupEntry | undefined = start; current?.parent !== undefined; ) {
      current = groups.get(lower(current.parent));
      if (!current || seen.has(lower(current.name))) break;
      seen.add(lower(current.name));
      if (!isDeployable(current)) path.push(current);
    }
    return path;
  }

  function expand(name: string): ReadonlySet<string> {
    const names = new Set<string>();
    for (const group of subtree(name)) {
      for (const member of group.members) {
        const repo = repos.get(lower(member));
        if (repo) names.add(repo.name);
      }
    }
    return names;
  }

  function domainsUnder(root: string): GroupEntry[] {
    return subtree(root).slice(1).filter((group) => !isDeployable(group)).sort(byName);
  }

  return {
    registry,
    repo: (name) => repos.get(lower(name)),
    group: (name) => groups.get(lower(name)),
    repoByGithub: (ownerSlashName) => reposByGithub.get(lower(ownerSlashName)),
    ownerDomain: (repo) => ownerDomains.get(lower(repo)),
    children,
    chain,
    rootOf(name) {
      const root = chain(name).at(-1);
      if (!root) throw new Error(`no such group: ${name}`);
      return root;
    },
    expand,
    isDeployable,
    umbrellas: () => [...groups.values()].filter(isUmbrella).sort(byName),
    domainsUnder,
    stats: () => {
      const all = [...groups.values()].filter((group) => !isDeployable(group));
      return {
        repos: repos.size,
        domains: all.filter((group) => group.parent !== undefined).length,
        umbrellas: all.filter(isUmbrella).length,
      };
    },
    umbrellaStats: (root) => ({ domains: domainsUnder(root).length, repos: expand(root).size }),
  };
}

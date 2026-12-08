import type { GroupEntry, RepoEntry } from "./model.js";
import type { RegistryIndex } from "./tree.js";

/** Who a change to one repo can reach, nearest first. Each tier is sorted by name. */
export interface ImpactTiers {
  repo: RepoEntry;
  /** The domain that lists the repo; a repo with no owner has only `declared`. */
  owner?: GroupEntry;
  /** Tier 1: groups whose `uses` names the repo, or a group that contains it. A group that lists the repo itself owns it, so it is not a user of it. */
  declared: GroupEntry[];
  /** Tier 2: the owner domain's other repos, unfiltered. */
  sameDomain: string[];
  /** Tier 3: the other groups under the owner's root, as candidates to check. */
  otherGroups: GroupEntry[];
  /** The owner domain is a sandbox, so sandbox groups are kept in tiers 1 and 3. */
  inSandbox: boolean;
}

const lower = (text: string): string => text.toLowerCase();
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The registry's three-tier impact rule for a repo, or `undefined` for a name the registry does not have.
 * Sandbox groups are dropped from tiers 1 and 3 unless the owner is itself a sandbox; deprecated ones are kept.
 */
export function computeImpact(index: RegistryIndex, repoName: string): ImpactTiers | undefined {
  const repo = index.repo(repoName);
  if (!repo) return undefined;
  const owner = index.ownerDomain(repo.name);
  const inSandbox = owner?.lifecycle === "sandbox";
  const kept = (group: GroupEntry): boolean => inSandbox || group.lifecycle !== "sandbox";

  const reaches = new Map<string, boolean>();
  const reachesRepo = (use: string): boolean => {
    const key = lower(use);
    let found = reaches.get(key);
    if (found === undefined) {
      const group = index.group(use);
      found = index.repo(use)?.name === repo.name || (group !== undefined && index.expand(group.name).has(repo.name));
      reaches.set(key, found);
    }
    return found;
  };
  const owns = (group: GroupEntry): boolean => group.members.some((member) => index.repo(member)?.name === repo.name);
  const declared = [...index.registry.groups.values()]
    .filter((group) => kept(group) && !owns(group) && group.uses.some(reachesRepo))
    .sort((a, b) => byName(a.name, b.name));

  const tiers: ImpactTiers = { repo, declared, sameDomain: [], otherGroups: [], inSandbox };
  if (!owner) return tiers;
  tiers.owner = owner;

  const siblings = new Set<string>();
  for (const member of owner.members) {
    const sibling = index.repo(member);
    if (sibling && sibling.name !== repo.name) siblings.add(sibling.name);
  }
  tiers.sameDomain = [...siblings].sort(byName);

  const chain = index.chain(owner.name);
  const root = chain.at(-1);
  if (root) {
    const excluded = new Set([...chain, ...declared].map((group) => lower(group.name)));
    tiers.otherGroups = index.domainsUnder(root.name).filter((group) => kept(group) && !excluded.has(lower(group.name)));
  }
  return tiers;
}

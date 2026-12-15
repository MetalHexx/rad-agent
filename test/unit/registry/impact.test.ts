import { describe, expect, it } from "vitest";
import { computeImpact } from "../../../src/registry/impact.js";
import { EMPTY_PERSONAL, addDomain, addRepo, mergePersonal, type PersonalOp } from "../../../src/registry/personal.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { impactRegistry, sandboxRegistry, smallRegistries, toRegistry, type RegistryDocument } from "../../support/registry-fixtures.js";

const index = (doc: RegistryDocument) => indexRegistry(toRegistry(doc));
const names = (groups: Array<{ name: string }>) => groups.map((group) => group.name);

describe("computeImpact", () => {
  const acme = index(impactRegistry);

  it("returns nothing for a repo the registry does not have", () => {
    expect(computeImpact(acme, "nope")).toBeUndefined();
  });

  it("finds declared users by repo, by group, and by a group whose descendant owns the repo", () => {
    const tiers = computeImpact(acme, "pay-api")!;
    expect(tiers.owner?.name).toBe("payments");
    // storefront names the repo, billing names payments, reporting names platform (payments' parent), old-billing
    // names it in another case, faraway is under another root. playground names it too but is a sandbox.
    expect(names(tiers.declared)).toEqual(["billing", "faraway", "old-billing", "reporting", "storefront"]);
  });

  it("lists the owner domain's other repos unfiltered, skipping dangling names", () => {
    expect(computeImpact(acme, "pay-api")!.sameDomain).toEqual(["ledger"]);
    expect(computeImpact(acme, "ledger")!.sameDomain).toEqual(["pay-api"]);
  });

  it("walks out from the owner to its root, skipping the owner chain, tier 1, sandboxes and deployables", () => {
    // Under acme: billing, legacy, old-billing, payments, payments-prod, platform, playground, reporting, storefront,
    // unrelated. `legacy` has no members and still counts: tier 3 applies no member filter.
    const tiers = computeImpact(acme, "pay-api")!;
    expect(names(tiers.otherGroups)).toEqual(["legacy", "unrelated"]);
    expect(tiers.inSandbox).toBe(false);
  });

  it("keeps deprecated groups, in tier 1 and tier 3", () => {
    const tiers = computeImpact(acme, "pay-api")!;
    expect(tiers.declared.find((group) => group.name === "old-billing")?.lifecycle).toBe("deprecated");
    expect(tiers.otherGroups.find((group) => group.name === "legacy")?.lifecycle).toBe("deprecated");
  });

  it("keeps sandbox groups when the owner domain is itself a sandbox", () => {
    const sandbox = index(sandboxRegistry);
    const inside = computeImpact(sandbox, "sbx-tool")!;
    expect(inside.inSandbox).toBe(true);
    expect(names(inside.declared)).toEqual(["lab"]);
    expect(names(inside.otherGroups)).toEqual(["payments", "scratch"]);

    const outside = computeImpact(sandbox, "pay-api")!;
    expect(outside.inSandbox).toBe(false);
    expect(outside.otherGroups).toEqual([]);
  });

  it("drops sandbox groups from tiers 1 and 3 only", () => {
    const lifecycle = index(smallRegistries.lifecycle);
    // payments is a sandbox: dropped from the others of a repo outside it, kept as the owner's own same-domain repos.
    expect(names(computeImpact(lifecycle, "web")!.otherGroups)).toEqual(["legacy"]);
    expect(names(computeImpact(lifecycle, "ledger")!.otherGroups)).toEqual(["odd"]);
    expect(names(computeImpact(lifecycle, "pay-api")!.otherGroups)).toEqual(["legacy", "odd"]);
  });

  it("gives a repo with no owner tier 1 only", () => {
    const tiers = computeImpact(acme, "orphan")!;
    expect(tiers.owner).toBeUndefined();
    expect(names(tiers.declared)).toEqual(["storefront"]);
    expect(tiers.sameDomain).toEqual([]);
    expect(tiers.otherGroups).toEqual([]);

    expect(computeImpact(index(smallRegistries.deployable), "ledger")!.owner).toBeUndefined();
  });

  it("does not count a group as a declared user of a repo it lists itself, even through a sibling deployable", () => {
    const base = smallRegistries.uses;
    const document: RegistryDocument = {
      ...base,
      repo_groups: {
        acme: { kind: "domain", description: "Umbrella", members: [] },
        // payments owns pay-api and says it uses a release train that also lists pay-api: it still owns the repo.
        payments: { kind: "domain", description: "Payments", members: ["pay-api", "ledger"], parent: "acme", uses: ["train"] },
        train: { kind: "deployable", description: "Release train", members: ["pay-api", "web"], parent: "acme" },
        storefront: { kind: "domain", description: "Storefront", members: ["web"], parent: "acme", uses: ["pay-api"] },
      },
    };
    const tiers = computeImpact(index(document), "pay-api")!;
    expect(tiers.owner?.name).toBe("payments");
    expect(names(tiers.declared)).toEqual(["storefront"]);
    expect(names(tiers.otherGroups)).toEqual([]);
  });

  it("counts a group that names the repo and an ancestor group of its owner", () => {
    const small = computeImpact(index(smallRegistries.uses), "pay-api")!;
    expect(names(small.declared)).toEqual(["storefront"]);
    expect(small.otherGroups).toEqual([]);
    expect(small.sameDomain).toEqual(["ledger"]);
  });
});

describe("computeImpact with personal entries", () => {
  const entries = (op: PersonalOp) => {
    if (!op.ok) throw new Error(op.problem);
    return op.entries;
  };

  it("gives a personal repo a same-domain tier, and lists it for its shared siblings", () => {
    const added = entries(
      addRepo(EMPTY_PERSONAL, {
        name: "mine",
        github: "Me/mine",
        remote: "https://github.com/Me/mine",
        defaultBranch: "main",
        description: "Mine",
        domain: "payments",
      }),
    );
    const merged = indexRegistry(mergePersonal(toRegistry(impactRegistry), added, undefined).registry);
    const tiers = computeImpact(merged, "mine")!;
    expect(tiers.owner?.name).toBe("payments");
    expect(tiers.sameDomain).toEqual(["ledger", "pay-api"]);
    expect(computeImpact(merged, "ledger")!.sameDomain).toEqual(["mine", "pay-api"]);
  });

  it("lists a personal domain among the other groups under the root", () => {
    const added = entries(addDomain(EMPTY_PERSONAL, { name: "mine", umbrella: "acme", description: "Mine" }));
    const merged = indexRegistry(mergePersonal(toRegistry(impactRegistry), added, undefined).registry);
    expect(names(computeImpact(merged, "pay-api")!.otherGroups)).toContain("mine");
  });
});

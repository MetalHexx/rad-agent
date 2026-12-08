import { describe, expect, it } from "vitest";
import { indexRegistry } from "../../../src/registry/tree.js";
import { generateRegistry, smallRegistries, toRegistry, type RegistryDocument } from "../../support/registry-fixtures.js";

const index = (doc: RegistryDocument) => indexRegistry(toRegistry(doc));
const names = (groups: Array<{ name: string }>) => groups.map((group) => group.name);

describe("indexRegistry", () => {
  const deployable = index(smallRegistries.deployable);

  it("looks entries up ignoring case and returns the canonical name", () => {
    expect(deployable.repo("PAY-API")?.name).toBe("pay-api");
    expect(deployable.group("Payments")?.name).toBe("payments");
    expect(deployable.repoByGithub("acme/PAY-api")?.name).toBe("pay-api");
    expect(deployable.repo("missing")).toBeUndefined();
  });

  it("finds the domain that owns a repo, not the deployable", () => {
    expect(deployable.ownerDomain("pay-api")?.name).toBe("payments");
    expect(deployable.ownerDomain("ledger")).toBeUndefined();
  });

  it("derives children from parent, deployables included, and the chain to the root", () => {
    expect(names(deployable.children("payments"))).toEqual(["payments-prod"]);
    expect(names(deployable.chain("payments-prod"))).toEqual(["payments-prod", "payments", "acme"]);
    expect(deployable.rootOf("payments-prod").name).toBe("acme");
    expect(deployable.chain("nope")).toEqual([]);
    expect(() => deployable.rootOf("nope")).toThrow();
  });

  it("expands a group to its members and every descendant's members", () => {
    expect([...deployable.expand("acme")].sort()).toEqual(["ledger", "pay-api"]);
    expect([...deployable.expand("payments")].sort()).toEqual(["ledger", "pay-api"]);
    expect([...deployable.expand("payments-prod")]).toEqual(["ledger"]);
  });

  it("counts and lists umbrellas and domains without the deployables", () => {
    expect(names(deployable.umbrellas())).toEqual(["acme"]);
    expect(names(deployable.domainsUnder("acme"))).toEqual(["payments"]);
    expect(deployable.stats()).toEqual({ repos: 3, domains: 1, umbrellas: 1 });
    expect(deployable.umbrellaStats("acme")).toEqual({ domains: 1, repos: 2 });
    expect(deployable.isDeployable(deployable.group("payments-prod")!)).toBe(true);
  });

  it("indexes a generated registry", () => {
    const big = index(generateRegistry({ umbrellas: 3, domainsPerUmbrella: 4, reposPerDomain: 5 }));
    expect(big.stats()).toEqual({ repos: 60, domains: 12, umbrellas: 3 });
    expect(big.umbrellaStats("umbrella-1")).toEqual({ domains: 4, repos: 20 });
    expect(names(big.umbrellas())).toEqual(["umbrella-0", "umbrella-1", "umbrella-2"]);
  });

  it("survives a parent cycle and dangling names", () => {
    const doc = generateRegistry({ umbrellas: 1, domainsPerUmbrella: 0, reposPerDomain: 0 });
    doc.repo_groups = {
      a: { kind: "domain", description: "", members: ["ghost"], parent: "b" },
      b: { kind: "domain", description: "", members: [], parent: "a" },
      c: { kind: "domain", description: "", members: [], parent: "nowhere" },
    };
    const cyclic = index(doc);
    expect(names(cyclic.chain("a"))).toEqual(["a", "b"]);
    expect(cyclic.expand("a").size).toBe(0);
    expect(names(cyclic.domainsUnder("a"))).toEqual(["b"]);
    expect(names(cyclic.chain("c"))).toEqual(["c"]);
  });
});

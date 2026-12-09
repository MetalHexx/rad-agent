import { describe, expect, it, vi } from "vitest";
import { planChange, type Change, type PlannedChange, type SourceTree } from "../../../src/registry/change.js";
import type { RepoFields } from "../../../src/registry/checks.js";

/**
 * `sabotage.addListItem` makes the real `addListItem` report success without editing anything: the shape of an editor
 * bug. It is how a test reaches the verification step, which must then refuse.
 */
const sabotage = vi.hoisted(() => ({ addListItem: false }));
vi.mock("../../../src/registry/fragment.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/registry/fragment.js")>();
  return {
    ...actual,
    addListItem: (...args: Parameters<typeof actual.addListItem>) =>
      sabotage.addListItem ? ({ ok: true, text: args[1] } as const) : actual.addListItem(...args),
  };
});

const lines = (...rows: string[]): string => rows.join("\n") + "\n";
const crlf = (text: string): string => text.replace(/\n/g, "\r\n");

const UMBRELLAS = lines("# Umbrellas. A domain lives in registry/<umbrella>/<domain>.yml", "repo_groups:", "  acme:", "    kind: domain", "    description: Acme", "    members: []");
const PAYMENTS = lines(
  "repos:",
  "  ledger:",
  "    remote: https://github.com/Acme/ledger",
  "    github: Acme/ledger",
  "    default_branch: main",
  "    description: >-",
  "      The ledger,",
  "      folded",
  "",
  "  invoices:",
  "    remote: https://github.com/Acme/invoices",
  "    github: Acme/invoices",
  "    default_branch: main",
  "    description: Invoices",
  "",
  "repo_groups:",
  "  payments:",
  "    kind: domain",
  "    owner_team: acme/payments",
  "    description: Payments",
  "    members:",
  "      - ledger",
  "      - invoices",
);
const SHOP = lines(
  "repos:",
  "    cart:",
  "        remote: https://github.com/Acme/cart",
  "        github: Acme/cart",
  "        default_branch: main",
  "        description: The cart",
  "",
  "repo_groups:",
  "    shop:",
  "        kind: domain",
  "        description: Shop",
  "        members: [cart]",
);
const EMPTY = lines("repos: {}", "", "repo_groups:", "  empty:", "    kind: domain", "    description: Nothing yet", "    members: []");
const STORE = lines(
  "repo_groups:",
  "  storefront:",
  "    kind: deployable",
  "    description: The storefront",
  "    members: [ledger]",
  "    uses:",
  "      - cart",
  "      - ledger",
);

const REGISTRY: Record<string, string> = {
  "registry/_umbrellas.yml": UMBRELLAS,
  "registry/acme/payments.yml": PAYMENTS,
  "registry/acme/shop.yml": SHOP,
  "registry/acme/empty.yml": EMPTY,
  "registry/acme/storefront.yml": STORE,
};

const treeOf = (files: Record<string, string>): SourceTree => ({
  files: () => Object.keys(files),
  read: (path) => files[path],
});
const registry = (overrides: Record<string, string | undefined> = {}): SourceTree => {
  const files = { ...REGISTRY };
  for (const [path, text] of Object.entries(overrides)) {
    if (text === undefined) delete files[path];
    else files[path] = text;
  }
  return treeOf(files);
};

const plan = (change: Change, tree: SourceTree = registry()): PlannedChange => {
  const result = planChange(change, tree);
  if (!result.ok) throw new Error(result.problem);
  return result.plan;
};
const refusal = (change: Change, tree: SourceTree = registry()): string => {
  const result = planChange(change, tree);
  if (result.ok) throw new Error("expected a refusal");
  return result.problem;
};
const written = (planned: PlannedChange): Record<string, string> => Object.fromEntries(planned.writes.map((write) => [write.path, write.text]));

const widget: RepoFields = {
  name: "widget",
  github: "Me/widget",
  remote: "https://github.com/Me/widget",
  defaultBranch: "main",
  description: "A widget",
};
const ledger: RepoFields = {
  name: "ledger",
  github: "Acme/ledger",
  remote: "https://github.com/Acme/ledger",
  defaultBranch: "main",
  description: "The ledger, folded",
};

describe("add-repo", () => {
  it("adds the entry and the membership to the domain's file", () => {
    const planned = plan({ kind: "add-repo", repo: { ...widget, domain: "payments" } });
    expect(written(planned)).toEqual({
      "registry/acme/payments.yml": PAYMENTS.replace(
        "\nrepo_groups:",
        lines(
          "",
          "  widget:",
          "    remote: https://github.com/Me/widget",
          "    github: Me/widget",
          "    default_branch: main",
          "    description: A widget",
        ) + "\nrepo_groups:",
      ) + "      - widget\n",
    });
    expect(planned.summary).toEqual(["Add repo widget to domain payments (registry/acme/payments.yml)"]);
    expect(planned.title).toBe("Add widget to payments");
    expect(planned.branchWords).toBe("add-widget");
  });

  it("follows a 4-space file with a flow list", () => {
    expect(written(plan({ kind: "add-repo", repo: { ...widget, domain: "shop" } }))).toEqual({
      "registry/acme/shop.yml": SHOP.replace(
        "\nrepo_groups:",
        lines(
          "",
          "    widget:",
          "        remote: https://github.com/Me/widget",
          "        github: Me/widget",
          "        default_branch: main",
          "        description: A widget",
        ) + "\nrepo_groups:",
      ).replace("[cart]", "[cart, widget]"),
    });
  });

  it("makes `repos: {}` a block and `members: []` a block list", () => {
    expect(written(plan({ kind: "add-repo", repo: { ...widget, domain: "empty" } }))).toEqual({
      "registry/acme/empty.yml": lines(
        "repos:",
        "  widget:",
        "    remote: https://github.com/Me/widget",
        "    github: Me/widget",
        "    default_branch: main",
        "    description: A widget",
        "",
        "repo_groups:",
        "  empty:",
        "    kind: domain",
        "    description: Nothing yet",
        "    members:",
        "      - widget",
      ),
    });
  });

  it("keeps CRLF line endings", () => {
    const tree = registry({ "registry/acme/payments.yml": crlf(PAYMENTS) });
    const text = written(plan({ kind: "add-repo", repo: { ...widget, domain: "payments" } }, tree))["registry/acme/payments.yml"]!;
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text.endsWith("      - widget\r\n")).toBe(true);
  });

  it("refuses an umbrella, a deployable, a missing group, and a taken name", () => {
    const add = (domain: string, name = "widget"): Change => ({ kind: "add-repo", repo: { ...widget, name, domain } });
    expect(refusal(add("acme"))).toContain("acme is an umbrella, not a domain");
    expect(refusal(add("storefront"))).toContain("storefront isn't a domain");
    expect(refusal(add("nope"))).toContain("nope isn't a group in the registry");
    expect(refusal(add("payments", "ledger"))).toContain("ledger is already a repo or group name");
    expect(refusal(add("payments", "Payments"))).toContain("isn't a registry name Rad Agent writes");
    expect(refusal(add("payments", "shop"))).toContain("shop is already a repo or group name");
  });
});

describe("add-domain", () => {
  const draft = { name: "billing", umbrella: "acme", description: "Billing", ownerTeam: "acme/billing" };

  it("writes only the new file, with the repos it brings, and does not touch the umbrellas file", () => {
    const planned = plan({ kind: "add-domain", domain: draft, repos: [widget] });
    expect(written(planned)).toEqual({
      "registry/acme/billing.yml": lines(
        "repos:",
        "  widget:",
        "    remote: https://github.com/Me/widget",
        "    github: Me/widget",
        "    default_branch: main",
        "    description: A widget",
        "",
        "repo_groups:",
        "  billing:",
        "    kind: domain",
        "    owner_team: acme/billing",
        "    description: Billing",
        "    members:",
        "      - widget",
      ),
    });
    expect(planned.summary).toEqual([
      "Add domain billing under acme (registry/acme/billing.yml)",
      "Add repo widget to domain billing (registry/acme/billing.yml)",
    ]);
    expect(planned.title).toBe("Add domain billing");
    expect(planned.branchWords).toBe("add-domain-billing");
  });

  it("writes a domain with no repos, in the line endings the registry uses", () => {
    const tree = registry({ "registry/_umbrellas.yml": crlf(UMBRELLAS) });
    expect(written(plan({ kind: "add-domain", domain: { name: "billing", umbrella: "acme", description: "Billing" }, repos: [] }, tree))).toEqual({
      "registry/acme/billing.yml": crlf(lines("repo_groups:", "  billing:", "    kind: domain", "    description: Billing", "    members: []")),
    });
  });

  it("refuses an unknown or non-umbrella parent, an existing file, a taken name, and an unsafe slug", () => {
    const add = (domain: Partial<typeof draft>, repos: RepoFields[] = []): Change => ({ kind: "add-domain", domain: { ...draft, ...domain }, repos });
    expect(refusal(add({ umbrella: "nope" }))).toContain("nope isn't an umbrella in the registry");
    expect(refusal(add({ umbrella: "payments" }))).toContain("payments isn't an umbrella in the registry");
    expect(refusal(add({ name: "payments" }))).toContain("registry/acme/payments.yml already exists");
    expect(refusal(add({ name: "ledger" }))).toContain("ledger is already a repo or group name");
    expect(refusal(add({}, [{ ...widget, name: "ledger" }]))).toContain("ledger is already a repo or group name");
    expect(refusal(add({}, [widget, widget]))).toContain("widget is already a repo or group name");
    expect(refusal(add({ name: "../evil" }))).toContain("isn't a registry name Rad Agent writes");
    expect(refusal(add({ umbrella: "../.." }))).toContain("isn't a registry name Rad Agent writes");
  });
});

describe("edit-repo", () => {
  it("edits the repo's own file only, replacing a block description whole", () => {
    const planned = plan({ kind: "edit-repo", name: "ledger", fields: { description: "The ledger: now one line", defaultBranch: "trunk" } });
    expect(written(planned)).toEqual({
      "registry/acme/payments.yml": PAYMENTS.replace("    default_branch: main\n    description: >-\n      The ledger,\n      folded\n", '    default_branch: trunk\n    description: "The ledger: now one line"\n'),
    });
    expect(planned.summary).toEqual(["Edit repo ledger: default_branch, description (registry/acme/payments.yml)"]);
    expect(planned.title).toBe("Edit ledger");
    expect(planned.branchWords).toBe("edit-ledger");
  });

  it("refuses an unknown repo, an empty edit, and an edit that changes nothing", () => {
    expect(refusal({ kind: "edit-repo", name: "nope", fields: { description: "x" } })).toContain("nope isn't a repo in the registry");
    expect(refusal({ kind: "edit-repo", name: "ledger", fields: {} })).toContain("nothing to change");
    expect(refusal({ kind: "edit-repo", name: "invoices", fields: { description: "Invoices" } })).toContain("would not alter any registry file");
  });
});

describe("move-repo", () => {
  it("moves a repo with a `>-` description from a 2-space file into a 4-space one", () => {
    const planned = plan({ kind: "move-repo", name: "ledger", to: "shop", repo: ledger });
    expect(written(planned)).toEqual({
      "registry/acme/payments.yml": lines(
        "repos:",
        "  invoices:",
        "    remote: https://github.com/Acme/invoices",
        "    github: Acme/invoices",
        "    default_branch: main",
        "    description: Invoices",
        "",
        "repo_groups:",
        "  payments:",
        "    kind: domain",
        "    owner_team: acme/payments",
        "    description: Payments",
        "    members:",
        "      - invoices",
      ),
      "registry/acme/shop.yml": SHOP.replace(
        "\nrepo_groups:",
        lines(
          "",
          "    ledger:",
          "        remote: https://github.com/Acme/ledger",
          "        github: Acme/ledger",
          "        default_branch: main",
          "        description: The ledger, folded",
        ) + "\nrepo_groups:",
      ).replace("[cart]", "[cart, ledger]"),
    });
    expect(planned.summary).toEqual([
      "Remove repo ledger (registry/acme/payments.yml)",
      "Remove ledger from payments members (registry/acme/payments.yml)",
      "Add repo ledger to domain shop (registry/acme/shop.yml)",
    ]);
    expect(planned.title).toBe("Move ledger to shop");
    expect(planned.branchWords).toBe("move-ledger");
  });

  it("leaves a deployable that lists the repo alone", () => {
    expect(Object.keys(written(plan({ kind: "move-repo", name: "ledger", to: "shop", repo: ledger })))).not.toContain("registry/acme/storefront.yml");
  });

  it("moves into a file whose repos is `{}`, and within one file", () => {
    const toEmpty = written(plan({ kind: "move-repo", name: "invoices", to: "empty", repo: { ...ledger, name: "invoices", github: "Acme/invoices", remote: "https://github.com/Acme/invoices", description: "Invoices" } }));
    expect(toEmpty["registry/acme/empty.yml"]).toBe(
      lines(
        "repos:",
        "  invoices:",
        "    remote: https://github.com/Acme/invoices",
        "    github: Acme/invoices",
        "    default_branch: main",
        "    description: Invoices",
        "",
        "repo_groups:",
        "  empty:",
        "    kind: domain",
        "    description: Nothing yet",
        "    members:",
        "      - invoices",
      ),
    );
    expect(toEmpty["registry/acme/payments.yml"]).toBe(
      lines(
        "repos:",
        "  ledger:",
        "    remote: https://github.com/Acme/ledger",
        "    github: Acme/ledger",
        "    default_branch: main",
        "    description: >-",
        "      The ledger,",
        "      folded",
        "",
        "repo_groups:",
        "  payments:",
        "    kind: domain",
        "    owner_team: acme/payments",
        "    description: Payments",
        "    members:",
        "      - ledger",
      ),
    );
  });

  it("refuses a target that isn't a domain, the repo's own domain, and a mismatched entry", () => {
    const move = (to: string, repo = ledger): Change => ({ kind: "move-repo", name: "ledger", to, repo });
    expect(refusal(move("acme"))).toContain("acme is an umbrella, not a domain");
    expect(refusal(move("storefront"))).toContain("storefront isn't a domain");
    expect(refusal(move("nope"))).toContain("nope isn't a group in the registry");
    expect(refusal(move("payments"))).toContain("ledger is already in payments");
    expect(refusal(move("shop", { ...ledger, name: "other" }))).toContain("doesn't match the repo's name");
  });

  it("refuses a repo listed by an umbrella, which would mean writing the umbrellas file", () => {
    const tree = registry({
      "registry/_umbrellas.yml": UMBRELLAS.replace("members: []", "members: [ledger]"),
      "registry/acme/payments.yml": PAYMENTS.replace("      - ledger\n", ""),
    });
    expect(refusal({ kind: "move-repo", name: "ledger", to: "shop", repo: ledger }, tree)).toContain("listed by an umbrella");
    expect(refusal({ kind: "move-repo", name: "ledger", to: "shop", repo: ledger }, registry({ "registry/_umbrellas.yml": tree.read("registry/_umbrellas.yml")! }))).toContain("listed by more than one domain");
  });
});

describe("remove-repo", () => {
  it("removes the entry and the name from every group's members and uses, in every file", () => {
    const planned = plan({ kind: "remove-repo", name: "ledger" });
    expect(written(planned)).toEqual({
      "registry/acme/payments.yml": PAYMENTS.replace(/  ledger:[\s\S]*?  invoices:/, "  invoices:").replace("      - ledger\n", ""),
      "registry/acme/storefront.yml": STORE.replace("members: [ledger]", "members: []").replace("      - ledger\n", ""),
    });
    expect(planned.summary).toEqual([
      "Remove repo ledger (registry/acme/payments.yml)",
      "Remove ledger from payments members (registry/acme/payments.yml)",
      "Remove ledger from storefront members (registry/acme/storefront.yml)",
      "Remove ledger from storefront uses (registry/acme/storefront.yml)",
    ]);
    expect(planned.title).toBe("Remove ledger");
    expect(planned.branchWords).toBe("remove-ledger");
  });

  it("strips the name from an umbrella that lists it", () => {
    const tree = registry({ "registry/_umbrellas.yml": UMBRELLAS.replace("members: []", "members:\n      - cart\n      - other") });
    expect(written(plan({ kind: "remove-repo", name: "cart" }, tree))["registry/_umbrellas.yml"]).toBe(UMBRELLAS.replace("members: []", "members:\n      - other"));
  });

  it("refuses a repo that isn't in the registry", () => {
    expect(refusal({ kind: "remove-repo", name: "nope" })).toContain("nope isn't a repo in the registry");
  });
});

describe("edit-domain", () => {
  it("edits a domain's description", () => {
    const planned = plan({ kind: "edit-domain", name: "shop", description: "The shop" });
    expect(written(planned)).toEqual({ "registry/acme/shop.yml": SHOP.replace("description: Shop", "description: The shop") });
    expect(planned.summary).toEqual(["Edit domain shop description (registry/acme/shop.yml)"]);
    expect(planned.title).toBe("Edit domain shop");
    expect(planned.branchWords).toBe("edit-domain-shop");
  });

  it("refuses umbrellas, deployables and unknown groups", () => {
    const edit = (name: string): Change => ({ kind: "edit-domain", name, description: "x" });
    expect(refusal(edit("acme"))).toContain("acme is an umbrella");
    expect(refusal(edit("storefront"))).toContain("storefront isn't a domain");
    expect(refusal(edit("nope"))).toContain("nope isn't a group in the registry");
  });
});

describe("refusals before any write", () => {
  const remove: Change = { kind: "remove-repo", name: "ledger" };

  it("refuses a registry without the umbrellas file", () => {
    expect(refusal(remove, registry({ "registry/_umbrellas.yml": undefined }))).toContain("the registry's layout isn't the one Rad Agent knows");
  });

  it("refuses YAML the editor doesn't handle in any file, naming the file and line", () => {
    const tree = registry({ "registry/acme/shop.yml": SHOP.replace("members: [cart]", "members: &keep [cart]") });
    expect(refusal(remove, tree)).toBe("registry/acme/shop.yml line 12 uses YAML this editor doesn't handle; make this change by hand");
  });

  it("refuses a name defined in two files", () => {
    const tree = registry({ "registry/acme/shop.yml": SHOP.replace("    cart:", "    ledger:") });
    expect(refusal(remove, tree)).toContain("ledger is defined in more than one registry file");
    const twin = registry({ "registry/acme/empty.yml": EMPTY.replace("empty:", "shop:") });
    expect(refusal({ kind: "edit-domain", name: "shop", description: "x" }, twin)).toContain("shop is defined in more than one registry file");
  });

  it("refuses a file it can't read and a path that leaves registry/", () => {
    expect(refusal(remove, { files: () => Object.keys(REGISTRY), read: (path) => (path.endsWith("shop.yml") ? undefined : REGISTRY[path]) })).toBe("couldn't read registry/acme/shop.yml");
    expect(refusal(remove, registry({ "registry/../outside.yml": "repos: {}\n" }))).toContain("is not a path Rad Agent will write");
  });

  it("ignores files that aren't registry YAML", () => {
    const tree: SourceTree = { files: () => [...Object.keys(REGISTRY), "README.md", "scripts/x.yml"], read: (path) => REGISTRY[path] };
    expect(plan(remove, tree).writes).toHaveLength(2);
  });
});

describe("verification", () => {
  it("refuses when a written file doesn't read back as intended", () => {
    sabotage.addListItem = true;
    try {
      expect(refusal({ kind: "add-repo", repo: { ...widget, domain: "payments" } })).toBe("couldn't edit registry/acme/payments.yml safely");
    } finally {
      sabotage.addListItem = false;
    }
    expect(plan({ kind: "add-repo", repo: { ...widget, domain: "payments" } }).writes).toHaveLength(1);
  });
});

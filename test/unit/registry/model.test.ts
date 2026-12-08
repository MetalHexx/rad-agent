import { describe, expect, it } from "vitest";
import { SUPPORTED_SCHEMA_VERSION, parseRegistry } from "../../../src/registry/model.js";
import { generateRegistry, smallRegistries, type RegistryDocument } from "../../support/registry-fixtures.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const published = (): RegistryDocument => ({
  meta: { schema_version: 1, source_sha: SHA, generated_at: "2026-12-06T02:55:06Z" },
  repos: {
    "rad-agent": {
      remote: "https://github.com/MetalHexx/rad-agent",
      github: "MetalHexx/rad-agent",
      default_branch: "main",
      description: "A thin distribution",
    },
  },
  repo_groups: {
    metalhexx: { kind: "domain", description: "Umbrella", members: [] },
    "rad-orc": {
      kind: "domain",
      description: "Orchestration",
      members: ["rad-agent"],
      parent: "metalhexx",
      uses: ["somewhere"],
      lifecycle: "sandbox",
      owner_team: "org/team",
    },
  },
});

/** Applies an edit to a fresh copy of the published document and parses the result. */
function parseEdited(edit: (doc: any) => void) {
  const doc = published();
  edit(doc);
  return parseRegistry(JSON.stringify(doc));
}

describe("parseRegistry", () => {
  it("reads the published shape into typed entries", () => {
    const result = parseRegistry(JSON.stringify(published()));
    if (!result.ok) throw new Error(result.detail);
    expect(result.registry.meta).toEqual({ schemaVersion: 1, sourceSha: SHA, generatedAt: "2026-12-06T02:55:06Z" });
    expect(result.registry.repos.get("rad-agent")).toEqual({
      name: "rad-agent",
      github: "MetalHexx/rad-agent",
      remote: "https://github.com/MetalHexx/rad-agent",
      defaultBranch: "main",
      description: "A thin distribution",
    });
    expect(result.registry.groups.get("rad-orc")).toMatchObject({
      parent: "metalhexx",
      members: ["rad-agent"],
      uses: ["somewhere"],
      lifecycle: "sandbox",
      ownerTeam: "org/team",
    });
    expect(result.registry.groups.get("metalhexx")).toMatchObject({ uses: [], lifecycle: "active" });
  });

  it("accepts the generated and hand-written fixtures", () => {
    for (const doc of [generateRegistry({ umbrellas: 3, domainsPerUmbrella: 4, reposPerDomain: 5 }), ...Object.values(smallRegistries)]) {
      expect(parseRegistry(JSON.stringify(doc)).ok).toBe(true);
    }
  });

  it("generates the same registry every time", () => {
    const shape = { umbrellas: 2, domainsPerUmbrella: 2, reposPerDomain: 2 };
    expect(generateRegistry(shape)).toEqual(generateRegistry(shape));
  });

  it("keeps unknown kinds, reads an unknown lifecycle as active, and ignores unknown fields", () => {
    const result = parseEdited((doc) => {
      doc.repo_groups["rad-orc"].kind = "something-new";
      doc.repo_groups["rad-orc"].lifecycle = "experimental";
      doc.repo_groups["rad-orc"].future = { anything: true };
      doc.extra = 1;
    });
    if (!result.ok) throw new Error(result.detail);
    expect(result.registry.groups.get("rad-orc")).toMatchObject({ kind: "something-new", lifecycle: "active" });
  });

  it("tolerates dangling members, uses and parents", () => {
    const result = parseEdited((doc) => {
      doc.repo_groups["rad-orc"].members = ["nope"];
      doc.repo_groups["rad-orc"].parent = "gone";
    });
    expect(result.ok).toBe(true);
  });

  it("reports text that is not JSON as a parse failure", () => {
    expect(parseRegistry("{nope")).toMatchObject({ ok: false, reason: "parse" });
  });

  it("reports a newer schema as too-new with its version", () => {
    const result = parseEdited((doc) => {
      doc.meta.schema_version = SUPPORTED_SCHEMA_VERSION + 1;
      doc.repos = "a shape this version cannot read";
    });
    expect(result).toMatchObject({ ok: false, reason: "too-new", schemaVersion: SUPPORTED_SCHEMA_VERSION + 1 });
  });

  const invalid: Array<[string, (doc: any) => void, string]> = [
    ["a non-object document", (doc) => Object.keys(doc).forEach((key) => delete doc[key]), ""],
    ["a fractional schema_version", (doc) => (doc.meta.schema_version = 1.5), "meta.schema_version"],
    ["a short source_sha", (doc) => (doc.meta.source_sha = "abc123"), "meta.source_sha"],
    ["a non-UTC generated_at", (doc) => (doc.meta.generated_at = "2026-12-06T02:55:06+01:00"), "meta.generated_at"],
    ["repos that is not an object", (doc) => (doc.repos = []), "repos"],
    ["a bad repo name", (doc) => (doc.repos["../evil"] = doc.repos["rad-agent"]), "repos."],
    ["a repo name over the length bound", (doc) => (doc.repos["a".repeat(201)] = doc.repos["rad-agent"]), "repos."],
    ["a bad group name", (doc) => (doc.repo_groups["bad name"] = doc.repo_groups.metalhexx), "repo_groups."],
    ["a github with no owner", (doc) => (doc.repos["rad-agent"].github = "rad-agent"), "repos.rad-agent.github"],
    ["a github name of ..", (doc) => (doc.repos["rad-agent"].github = "MetalHexx/.."), "repos.rad-agent.github"],
    ["a github name ending in .GIT", (doc) => (doc.repos["rad-agent"].github = "MetalHexx/rad-agent.GIT"), "repos.rad-agent.github"],
    ["a non-github remote", (doc) => (doc.repos["rad-agent"].remote = "https://gitlab.com/MetalHexx/rad-agent"), "repos.rad-agent.remote"],
    ["a remote with a suffix", (doc) => (doc.repos["rad-agent"].remote = "https://github.com/a/b?x=1"), "repos.rad-agent.remote"],
    ["a remote with a lookalike host", (doc) => (doc.repos["rad-agent"].remote = "https://github.com.evil.io/a/b"), "repos.rad-agent.remote"],
    ["a default_branch that is not a string", (doc) => (doc.repos["rad-agent"].default_branch = 7), "repos.rad-agent.default_branch"],
    ["a description that is not a string", (doc) => (doc.repos["rad-agent"].description = null), "repos.rad-agent.description"],
    ["members that is not an array", (doc) => (doc.repo_groups["rad-orc"].members = "rad-agent"), "repo_groups.rad-orc.members"],
    ["a member with a bad name", (doc) => (doc.repo_groups["rad-orc"].members = ["a/b"]), "repo_groups.rad-orc.members"],
    ["a bad uses entry", (doc) => (doc.repo_groups["rad-orc"].uses = [3]), "repo_groups.rad-orc.uses"],
    ["a bad parent", (doc) => (doc.repo_groups["rad-orc"].parent = "x y"), "repo_groups.rad-orc.parent"],
    ["a bad owner_team", (doc) => (doc.repo_groups["rad-orc"].owner_team = "not a team"), "repo_groups.rad-orc.owner_team"],
    ["an owner_team with a trailing hyphen", (doc) => (doc.repo_groups["rad-orc"].owner_team = "org/team-"), "repo_groups.rad-orc.owner_team"],
    ["a lifecycle that is not a string", (doc) => (doc.repo_groups["rad-orc"].lifecycle = 1), "repo_groups.rad-orc.lifecycle"],
    ["a kind that is not a string", (doc) => (doc.repo_groups["rad-orc"].kind = []), "repo_groups.rad-orc.kind"],
  ];
  for (const [name, edit, path] of invalid) {
    it(`rejects ${name} and names the path`, () => {
      const result = parseEdited(edit);
      expect(result).toMatchObject({ ok: false, reason: "invalid" });
      if (!result.ok) expect(result.detail).toContain(path);
    });
  }

  it("never echoes a rejected value, and prints a hostile key safely", () => {
    const hostile = "<script>\u001b[31m" + "x".repeat(100);
    const result = parseEdited((doc) => {
      doc.repos["rad-agent"].github = "<script>alert(1)</script>";
      doc.repos[hostile] = { ...doc.repos["rad-agent"], remote: "https://evil.example/a/b" };
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).not.toContain("alert");

    const keyed = parseEdited((doc) => {
      doc.repos[hostile] = { ...doc.repos["rad-agent"] };
    });
    if (keyed.ok) throw new Error("expected a rejection");
    expect(keyed.detail).not.toMatch(/[\u0000-\u001f]/);
    expect(keyed.detail.length).toBeLessThan(120);
  });

  it("rejects a default_branch with whitespace or control characters, and keeps one with printable punctuation", () => {
    for (const branch of ["a\nb", "a b", "a\u001b[31m"]) {
      const result = parseEdited((doc) => (doc.repos["rad-agent"].default_branch = branch));
      expect(result).toMatchObject({ ok: false, reason: "invalid" });
      if (!result.ok) expect(result.detail).toContain("repos.rad-agent.default_branch");
    }
    for (const branch of ["release/1.x", "<b>", 'a"b']) {
      expect(parseEdited((doc) => (doc.repos["rad-agent"].default_branch = branch)).ok, branch).toBe(true);
    }
  });
});

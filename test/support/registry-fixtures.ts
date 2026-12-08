import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parseRegistry, type Registry } from "../../src/registry/model.js";

/** A published `registry.json`, as a plain object. */
export type RegistryDocument = Record<string, unknown>;

const META = { schema_version: 1, source_sha: "0123456789abcdef0123456789abcdef01234567", generated_at: "2026-12-06T02:55:06Z" };

function repoEntry(name: string, github = `Acme/${name}`): Record<string, unknown> {
  return {
    remote: `https://github.com/${github}`,
    github,
    default_branch: "main",
    description: `The ${name} repository`,
  };
}

/** A deterministic registry of `umbrellas` roots, each with `domainsPerUmbrella` domains of `reposPerDomain` repos. */
export function generateRegistry(shape: { umbrellas: number; domainsPerUmbrella: number; reposPerDomain: number }): RegistryDocument {
  const repos: Record<string, unknown> = {};
  const groups: Record<string, unknown> = {};
  for (let u = 0; u < shape.umbrellas; u += 1) {
    const umbrella = `umbrella-${u}`;
    groups[umbrella] = { kind: "domain", description: `The ${umbrella} umbrella`, members: [] };
    for (let d = 0; d < shape.domainsPerUmbrella; d += 1) {
      const domain = `${umbrella}-domain-${d}`;
      const members: string[] = [];
      for (let r = 0; r < shape.reposPerDomain; r += 1) {
        const repo = `${domain}-repo-${r}`;
        repos[repo] = repoEntry(repo);
        members.push(repo);
      }
      groups[domain] = { kind: "domain", description: `The ${domain} domain`, members, parent: umbrella };
    }
  }
  return { meta: { ...META }, repos, repo_groups: groups };
}

/** Parses a document the way the app does; throws if it is not valid, so a broken fixture fails loudly. */
export function toRegistry(document: RegistryDocument): Registry {
  const result = parseRegistry(JSON.stringify(document));
  if (!result.ok) throw new Error(`fixture is not a valid registry: ${result.detail}`);
  return result.registry;
}

const SMALL_REPOS = { "pay-api": repoEntry("pay-api"), ledger: repoEntry("ledger"), web: repoEntry("web") };

export const smallRegistries: Record<"uses" | "lifecycle" | "ownerTeam" | "deployable", RegistryDocument> = {
  uses: {
    meta: { ...META },
    repos: SMALL_REPOS,
    repo_groups: {
      acme: { kind: "domain", description: "Umbrella", members: [] },
      payments: { kind: "domain", description: "Payments", members: ["pay-api", "ledger"], parent: "acme" },
      storefront: {
        kind: "domain",
        description: "Storefront",
        members: ["web"],
        parent: "acme",
        uses: ["pay-api", "payments", "acme"],
      },
    },
  },
  lifecycle: {
    meta: { ...META },
    repos: SMALL_REPOS,
    repo_groups: {
      acme: { kind: "domain", description: "Umbrella", members: [] },
      payments: { kind: "domain", description: "Payments", members: ["pay-api"], parent: "acme", lifecycle: "sandbox" },
      legacy: { kind: "domain", description: "Legacy", members: ["ledger"], parent: "acme", lifecycle: "deprecated" },
      odd: { kind: "domain", description: "Odd", members: ["web"], parent: "acme", lifecycle: "experimental" },
    },
  },
  ownerTeam: {
    meta: { ...META },
    repos: SMALL_REPOS,
    repo_groups: {
      acme: { kind: "domain", description: "Umbrella", members: [], owner_team: "acme-org/platform_team" },
      payments: { kind: "domain", description: "Payments", members: ["pay-api"], parent: "acme" },
    },
  },
  deployable: {
    meta: { ...META },
    repos: SMALL_REPOS,
    repo_groups: {
      acme: { kind: "domain", description: "Umbrella", members: [] },
      payments: { kind: "domain", description: "Payments", members: ["pay-api"], parent: "acme" },
      "payments-prod": { kind: "deployable", description: "Production", members: ["ledger"], parent: "payments" },
    },
  },
};

function writeConfig(gitDir: string, remotes: Record<string, string>): void {
  const sections = Object.entries(remotes).map(([name, url]) => `[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`);
  writeFileSync(join(gitDir, "config"), `[core]\n\trepositoryformatversion = 0\n${sections.join("")}`);
}

/** A repository made of files alone: `<dir>/.git` with a HEAD and a config holding the remotes, in order. */
export function makeGitRepo(dir: string, remotes: Record<string, string>): string {
  const gitDir = join(dir, ".git");
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
  writeConfig(gitDir, remotes);
  return dir;
}

/** A linked worktree of `mainRoot`: a `.git` file in `worktreeDir` pointing at `<main>/.git/worktrees/<name>`. */
export function makeWorktree(mainRoot: string, worktreeDir: string): string {
  const gitDir = join(mainRoot, ".git", "worktrees", basename(worktreeDir));
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feature\n");
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  writeFileSync(join(gitDir, "gitdir"), `${join(worktreeDir, ".git")}\n`);
  writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
  return worktreeDir;
}

/** A submodule `name` of `superRoot`: its git directory under `<super>/.git/modules`, reached by a relative `gitdir:`. */
export function makeSubmodule(superRoot: string, name: string, remotes: Record<string, string>): string {
  const gitDir = join(superRoot, ".git", "modules", name);
  const dir = join(superRoot, name);
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
  writeConfig(gitDir, remotes);
  writeFileSync(join(dir, ".git"), `gitdir: ${relative(resolve(dir), gitDir).split("\\").join("/")}\n`);
  return dir;
}

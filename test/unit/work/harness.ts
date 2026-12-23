import { GITHUB_API, type GitHubSource } from "../../../src/github/client.js";
import { createBranch } from "../../../src/github/files.js";
import { openPull } from "../../../src/github/pulls.js";
import type { DecideEnv } from "../../../src/work/decide.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { writeIntent } from "../../../src/work/intent.js";
import { fetchItem, type ItemDetail } from "../../../src/work/item.js";
import { createGitHubWorld, type GitHubWorld, type WorldRepo } from "../../support/github-world.js";

export const REPO = "Acme/team";

/** Two product owners and one person who is not. */
export const TEAM = `version: 1
name: Claims
members:
  - name: Dana Reyes
    github: dana-reyes
    roles: [product-owner]
  - name: Sam Ortiz
    github: sam-ortiz
    roles: [product-owner]
  - name: Erin Ng
    github: erin-ng
    roles: []
`;

export const SOLO = `version: 1
name: Claims
members:
  - name: Dana Reyes
    github: dana-reyes
    roles: [product-owner]
`;

export const DAY = new Date("2026-12-17T10:00:00Z");

export interface Harness {
  world: GitHubWorld;
  repo: WorldRepo;
  src: GitHubSource;
  /** Acts as `login` from now on and returns the source. */
  as: (login: string) => GitHubSource;
  sleeps: number[];
  env: () => DecideEnv;
}

/** A team repo in an in-memory GitHub where everyone can write, acting as Dana until `as` says otherwise. `approvals` is what a merge into main needs. */
export function setup(o: { approvals?: number; team?: string; files?: Record<string, string> } = {}): Harness {
  const world = createGitHubWorld();
  world.login = "dana-reyes";
  const repo = world.addRepo(REPO, {
    files: { "team/team.yml": o.team ?? TEAM, ...o.files },
    access: { "dana-reyes": "write", "sam-ortiz": "write", "erin-ng": "write" },
    approvals: o.approvals ?? 0,
  });
  const src: GitHubSource = { apiBase: GITHUB_API, repo: REPO, token: "test-token", fetch: world.fetch };
  const sleeps: number[] = [];
  return {
    world,
    repo,
    src,
    as: (login) => {
      world.login = login;
      return src;
    },
    sleeps,
    env: () => ({ src, sleep: async (ms) => void sleeps.push(ms) }),
  };
}

/** Reads an item that must be there. */
export async function read(h: Harness, id: string): Promise<ItemDetail> {
  const item = await fetchItem(h.src, id);
  if (item === undefined) throw new Error(`no item ${id}`);
  return item;
}

/** A work item put straight into the world, as `author`: a branch with its document, and a pull request unless `submitted` is false. */
export async function seed(h: Harness, id: string, o: { title?: string; author?: string; submitted?: boolean; body?: string } = {}): Promise<number | undefined> {
  const author = o.author ?? "erin-ng";
  const was = h.world.login;
  h.world.login = author;
  await createBranch(h.src, branchOf(id), "main");
  const text = writeIntent({ version: 1, title: o.title ?? id, askedBy: author, date: id.slice(0, 10), domains: [], body: o.body ?? `# ${o.title ?? id}\n` });
  h.repo.write(documentPathOf(id), text, branchOf(id));
  const number = o.submitted === false ? undefined : await openPull(h.src, { title: o.title ?? id, body: "", head: branchOf(id), base: "main" });
  h.world.login = was;
  return number;
}

import { GITHUB_API, type GitHubSource } from "../../../src/github/client.js";
import type { SharedEnv } from "../../../src/team/shared.js";
import { createGitHubWorld, type GitHubWorld } from "../../support/github-world.js";

/** A world and the pieces to talk to it as `login`, with a sign-in from the environment and no waiting. */
export function setup(login = "casey"): { world: GitHubWorld; env: (repo: string) => SharedEnv; src: (repo: string) => GitHubSource } {
  const world = createGitHubWorld();
  world.login = login;
  const env = (repo: string): SharedEnv => ({
    env: { GH_TOKEN: "test-token" },
    repo,
    apiBase: GITHUB_API,
    fetch: world.fetch,
    now: () => new Date("2026-01-02T03:04:05Z"),
    sleep: async () => {},
  });
  return { world, env, src: (repo) => ({ apiBase: GITHUB_API, repo, token: "test-token", fetch: world.fetch }) };
}

export const TEAM_YML = `version: 1
name: Claims
members:
  - name: Dana Reyes
    github: dana-reyes
    roles: [product-owner]
  - name: Sam Ortiz
    github: sam-ortiz
    roles: []
`;

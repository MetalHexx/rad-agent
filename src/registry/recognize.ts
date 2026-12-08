import { isAbsolute, relative, resolve, sep } from "node:path";
import type { BindingsFile } from "./bindings.js";
import { remoteIdentity } from "./identity.js";
import { findGitLocation, type GitLocation } from "./location.js";
import type { RegistryIndex } from "./tree.js";

export type Standing =
  | { kind: "registered"; repo: string; location: GitLocation }
  | { kind: "unregistered"; identity?: string; location: GitLocation }
  /** The folder holds bound repos at any depth and is not itself in a git repository. */
  | { kind: "bound-folder"; repos: string[] }
  | { kind: "elsewhere" };

/** Prefers `origin`, otherwise the first in config order, so a fork whose `upstream` is registered is the original. */
const preferred = <T extends { remote: string }>(candidates: T[]): T | undefined =>
  candidates.find((candidate) => candidate.remote === "origin") ?? candidates[0];

const isInside = (folder: string, path: string): boolean => {
  const rel = relative(folder, resolve(path));
  return rel !== "" && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
};

/** Where the agent stands: in a registered repo, in some other git repo, in a folder of bound repos, or elsewhere. */
export function findStanding(index: RegistryIndex, cwd: string, bindings: BindingsFile): Standing {
  const location = findGitLocation(cwd);
  if (location) {
    const identified = location.remotes.map((remote) => ({ remote: remote.name, identity: remoteIdentity(remote.url) }));
    const matched = identified.flatMap(({ remote, identity }) => {
      const repo = identity === undefined ? undefined : index.repoByGithub(identity);
      return repo ? [{ remote, repo: repo.name }] : [];
    });
    const registered = preferred(matched);
    if (registered) return { kind: "registered", repo: registered.repo, location };
    const named = preferred(identified.filter((entry) => entry.identity !== undefined));
    return named?.identity === undefined
      ? { kind: "unregistered", location }
      : { kind: "unregistered", identity: named.identity, location };
  }
  const folder = resolve(cwd);
  const repos = Object.entries(bindings.bindings)
    .filter(([, binding]) => isInside(folder, binding.path))
    .flatMap(([name]) => {
      const repo = index.repo(name);
      return repo ? [repo.name] : [];
    })
    .sort();
  return repos.length > 0 ? { kind: "bound-folder", repos } : { kind: "elsewhere" };
}

import { describe, expect, it } from "vitest";
import { remoteIdentity } from "../../../src/registry/identity.js";

describe("remoteIdentity", () => {
  const same: Array<[string, string]> = [
    ["https://github.com/MetalHexx/rad-agent", "metalhexx/rad-agent"],
    ["https://github.com/MetalHexx/rad-agent.git", "metalhexx/rad-agent"],
    ["https://github.com/MetalHexx/rad-agent.GIT/", "metalhexx/rad-agent"],
    ["http://example.com/Owner/Name", "owner/name"],
    ["https://user:token@github.com:443/Owner/Name.git", "owner/name"],
    ["https://gitlab.example.org/team/tool", "team/tool"],
    ["ssh://git@github.com/MetalHexx/rad-agent.git", "metalhexx/rad-agent"],
    ["ssh://github.com:2222/MetalHexx/rad-agent/", "metalhexx/rad-agent"],
    ["git@github.com:MetalHexx/rad-agent.git", "metalhexx/rad-agent"],
    ["git@github.com:MetalHexx/rad-agent", "metalhexx/rad-agent"],
    ["github-work:MetalHexx/rad-agent", "metalhexx/rad-agent"],
    ["deploy@github-work:MetalHexx/rad-agent.git", "metalhexx/rad-agent"],
    ["https://github.com/a/b.git.git", "a/b.git"],
  ];
  for (const [url, identity] of same) {
    it(`reads ${url}`, () => expect(remoteIdentity(url)).toBe(identity));
  }

  const rejected = [
    "",
    "C:/x/y",
    "C:\\x\\y",
    "/srv/git/repo.git",
    "../sibling/repo",
    "https://github.com/only-owner",
    "https://github.com/a/b/c",
    "git@github.com:a/b/c",
    "https://github.com/./name",
    "https://github.com/../name",
    "https://github.com/owner/..",
    "https://github.com/owner/.git",
    "git@github.com:owner/.",
    "https://github.com//name",
    "https://github.com/owner/na me",
    "ftp://github.com/a/b",
    "file:///srv/a/b",
  ];
  for (const url of rejected) {
    it(`does not read ${JSON.stringify(url)}`, () => expect(remoteIdentity(url)).toBeUndefined());
  }
});

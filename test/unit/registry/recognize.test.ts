import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BindingsFile } from "../../../src/registry/bindings.js";
import { findStanding } from "../../../src/registry/recognize.js";
import { EMPTY_PERSONAL, addRepo, mergePersonal } from "../../../src/registry/personal.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { makeGitRepo, makeSubmodule, makeWorktree, smallRegistries, toRegistry } from "../../support/registry-fixtures.js";

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rad-standing-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const index = indexRegistry(toRegistry(smallRegistries.uses));
const none: BindingsFile = { bindings: {} };
const bind = (name: string, path: string): BindingsFile["bindings"] => ({ [name]: { path, boundAt: "2026-12-06T02:55:06Z" } });

describe("findStanding", () => {
  const forms = {
    https: "https://github.com/Acme/pay-api",
    "https with .git": "https://github.com/acme/pay-api.git",
    ssh: "git@github.com:Acme/pay-api",
    "ssh with .git": "ssh://git@github.com/Acme/pay-api.git",
    "ssh host alias": "github-work:Acme/pay-api.git",
  };
  for (const [form, url] of Object.entries(forms)) {
    it(`recognizes a repo cloned over ${form}`, () => {
      const root = makeGitRepo(join(temp, "clone"), { origin: url });
      expect(findStanding(index, root, none)).toMatchObject({ kind: "registered", repo: "pay-api" });
    });
  }

  it("recognizes a subfolder, a worktree with its main checkout, and a submodule", () => {
    const main = makeGitRepo(join(temp, "main"), { origin: "https://github.com/acme/pay-api" });
    const sub = join(main, "src", "deep");
    mkdirSync(sub, { recursive: true });
    expect(findStanding(index, sub, none)).toMatchObject({ kind: "registered", repo: "pay-api" });

    const worktree = makeWorktree(main, join(temp, "wt"));
    const inWorktree = findStanding(index, worktree, none);
    expect(inWorktree).toMatchObject({ kind: "registered", repo: "pay-api" });
    if (inWorktree.kind === "registered") expect(inWorktree.location.mainCheckout).toBe(main);

    const parent = makeGitRepo(join(temp, "super"), { origin: "https://github.com/acme/unknown" });
    const module = makeSubmodule(parent, "ledger", { origin: "https://github.com/acme/ledger" });
    expect(findStanding(index, module, none)).toMatchObject({ kind: "registered", repo: "ledger" });
  });

  it("recognizes a fork by its registered upstream, and lets origin win a tie", () => {
    const fork = makeGitRepo(join(temp, "fork"), { origin: "https://github.com/me/pay-api", upstream: "https://github.com/acme/pay-api" });
    expect(findStanding(index, fork, none)).toMatchObject({ kind: "registered", repo: "pay-api" });

    const tie = makeGitRepo(join(temp, "tie"), { upstream: "https://github.com/acme/ledger", origin: "https://github.com/acme/web" });
    expect(findStanding(index, tie, none)).toMatchObject({ kind: "registered", repo: "web" });

    const noOrigin = makeGitRepo(join(temp, "no-origin"), { b: "https://github.com/acme/web", a: "https://github.com/acme/ledger" });
    expect(findStanding(index, noOrigin, none)).toMatchObject({ kind: "registered", repo: "web" });
  });

  it("reports an unregistered repo with its identity, or without one", () => {
    const stranger = makeGitRepo(join(temp, "stranger"), { origin: "https://github.com/Someone/Else.git" });
    expect(findStanding(index, stranger, none)).toMatchObject({ kind: "unregistered", identity: "someone/else" });
    const odd = makeGitRepo(join(temp, "odd"), { origin: "C:/x/y" });
    const standing = findStanding(index, odd, none);
    expect(standing).toMatchObject({ kind: "unregistered" });
    expect("identity" in standing).toBe(false);
    const bare = makeGitRepo(join(temp, "bare"), {});
    expect(findStanding(index, bare, none).kind).toBe("unregistered");
  });

  it("prefers a repo's own standing over a binding that lies inside it", () => {
    const stranger = makeGitRepo(join(temp, "stranger"), { origin: "https://github.com/someone/else" });
    const nested = join(stranger, "pay");
    mkdirSync(nested);
    expect(findStanding(index, stranger, { bindings: bind("pay-api", nested) }).kind).toBe("unregistered");
  });

  it("reports a folder that holds bound repos at any depth", () => {
    const projects = join(temp, "projects");
    const pay = join(projects, "a", "b", "pay");
    const ledger = join(projects, "ledger");
    mkdirSync(pay, { recursive: true });
    mkdirSync(ledger);
    const bindings = { bindings: { ...bind("pay-api", pay), ...bind("ledger", ledger), ...bind("web", join(temp, "elsewhere")), ...bind("ghost", ledger) } };
    expect(findStanding(index, projects, bindings)).toEqual({ kind: "bound-folder", repos: ["ledger", "pay-api"] });
  });

  it("is elsewhere when nothing is bound inside the folder", () => {
    const folder = join(temp, "empty");
    mkdirSync(folder);
    expect(findStanding(index, folder, none)).toEqual({ kind: "elsewhere" });
    expect(findStanding(index, folder, { bindings: bind("pay-api", folder) })).toEqual({ kind: "elsewhere" });
    expect(findStanding(index, folder, { bindings: bind("pay-api", join(temp, "empty-sibling")) })).toEqual({ kind: "elsewhere" });
  });
});

describe("findStanding with personal entries", () => {
  it("recognizes a folder whose origin is a personal repo as registered", () => {
    const added = addRepo(EMPTY_PERSONAL, {
      name: "mine",
      github: "Me/mine",
      remote: "https://github.com/Me/mine",
      defaultBranch: "main",
      description: "Mine",
      domain: "payments",
    });
    if (!added.ok) throw new Error(added.problem);
    const merged = indexRegistry(mergePersonal(toRegistry(smallRegistries.uses), added.entries, undefined).registry);
    const folder = makeGitRepo(join(temp, "mine"), { origin: "git@github.com:me/MINE.git" });
    expect(findStanding(merged, folder, none)).toMatchObject({ kind: "registered", repo: "mine" });
    expect(findStanding(index, folder, none).kind).toBe("unregistered");
  });
});

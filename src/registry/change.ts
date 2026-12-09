/**
 * Turns one shared-registry change into the exact file writes it needs. The registry's layout is
 * `registry/_umbrellas.yml` (the umbrellas) and `registry/<umbrella>/<domain>.yml` (a domain and its repos). Every
 * edit goes through `fragment.ts`, each written file is re-read to check it says what was meant, and anything the
 * editor can't do safely is refused with a problem the person can act on.
 */
import { SLUG, type DomainDraft, type RepoDraft, type RepoEdit, type RepoFields } from "./checks.js";
import {
  addListItem,
  addRepoEntry,
  newDomainFile,
  readOutline,
  removeListItem,
  removeRepoEntry,
  setGroupDescription,
  setRepoFields,
  type EditResult,
  type Outline,
} from "./fragment.js";
import { sanitizeRegistryText } from "./text.js";
import { PRODUCT } from "../product.js";

export type Change =
  /** Into an existing shared domain. */
  | { kind: "add-repo"; repo: RepoDraft }
  /** A new domain file with any repos it brings. */
  | { kind: "add-domain"; domain: DomainDraft; repos: RepoFields[] }
  | { kind: "edit-repo"; name: string; fields: RepoEdit }
  /** `repo` is the entry's current fields, from the merged index. */
  | { kind: "move-repo"; name: string; to: string; repo: RepoFields }
  | { kind: "remove-repo"; name: string }
  | { kind: "edit-domain"; name: string; description: string };

export interface SourceTree {
  /** Posix repo-relative paths under `registry/` ending `.yml`. */
  files(): string[];
  read(path: string): string | undefined;
}

export interface PlannedChange {
  writes: Array<{ path: string; text: string }>;
  /** One line per effect. */
  summary: string[];
  title: string;
  /** Slug words for the branch name, like `add-widget`. */
  branchWords: string;
}

type Plan = { ok: true; plan: PlannedChange } | { ok: false; problem: string };
type Failure = { ok: false; problem: string };
type Step = { ok: true } | Failure;
type Built = ({ ok: true } & Omit<PlannedChange, "writes">) | Failure;

const UMBRELLAS = "registry/_umbrellas.yml";
const REGISTRY_ROOT = "registry/";
const LAYOUT_PROBLEM = `the registry's layout isn't the one ${PRODUCT.name} knows`;
const REPO_FIELD_KEYS: Array<[keyof RepoEdit, string]> = [
  ["remote", "remote"],
  ["github", "github"],
  ["defaultBranch", "default_branch"],
  ["description", "description"],
];

interface Source {
  path: string;
  text: string;
  outline: Outline;
}
type Group = Outline["groups"][number];
type Expectation = (outline: Outline) => Outline;

const refuse = (problem: string): Failure => ({ ok: false, problem });

/** Runs the steps in order and stops at the first that fails. */
function inOrder(...steps: Array<() => Step>): Step {
  for (const step of steps) {
    const result = step();
    if (!result.ok) return result;
  }
  return { ok: true };
}
const shown = (text: string): string => sanitizeRegistryText(text, 200);
const isSlug = (text: string): boolean => SLUG.test(text);
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function safePath(path: string): boolean {
  return (
    path.startsWith(REGISTRY_ROOT) &&
    path.endsWith(".yml") &&
    !path.includes("\\") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function loadSources(tree: SourceTree): { ok: true; sources: Source[] } | Failure {
  const paths = [...new Set(tree.files().filter((path) => path.startsWith(REGISTRY_ROOT) && path.endsWith(".yml")))].sort();
  const unsafe = paths.find((path) => !safePath(path));
  if (unsafe !== undefined) return refuse(`${shown(unsafe)} is not a path ${PRODUCT.name} will write`);
  if (!paths.includes(UMBRELLAS)) return refuse(`${LAYOUT_PROBLEM}: ${UMBRELLAS} is missing`);
  const sources: Source[] = [];
  for (const path of paths) {
    const text = tree.read(path);
    if (text === undefined) return refuse(`couldn't read ${path}`);
    const outline = readOutline(path, text);
    if (!outline.ok) return outline;
    sources.push({ path, text, outline: outline.outline });
  }
  return { ok: true, sources };
}

/** The edits of one change, applied in order to working copies of the files, with what each written file must then say. */
class Workspace {
  private readonly current = new Map<string, string>();
  private readonly original = new Map<string, string>();
  private readonly expectations = new Map<string, Expectation[]>();

  constructor(readonly sources: Source[]) {
    for (const source of sources) this.original.set(source.path, source.text);
  }

  textOf(path: string): string {
    return this.current.get(path) ?? this.original.get(path) ?? "";
  }

  /** Edits `path`; `expect` is the outline the file must read back as. */
  apply(path: string, run: (text: string) => EditResult, expect: Expectation): Step {
    const result = run(this.textOf(path));
    if (!result.ok) return result;
    this.current.set(path, result.text);
    this.expectations.set(path, [...(this.expectations.get(path) ?? []), expect]);
    return { ok: true };
  }

  /** A file that does not exist yet. */
  create(path: string, text: string, outline: Outline): void {
    this.current.set(path, text);
    this.expectations.set(path, [() => outline]);
  }

  writes(): { ok: true; writes: PlannedChange["writes"] } | Failure {
    const writes: PlannedChange["writes"] = [];
    for (const [path, text] of [...this.current].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (text === this.original.get(path)) continue;
      if (!safePath(path)) return refuse(`${shown(path)} is not a path ${PRODUCT.name} will write`);
      const reread = readOutline(path, text);
      const before = this.sources.find((source) => source.path === path)?.outline ?? { repos: [], groups: [] };
      const expected = (this.expectations.get(path) ?? []).reduce((outline, step) => step(outline), before);
      if (!reread.ok || describe(reread.outline) !== describe(expected)) return refuse(`couldn't edit ${path} safely`);
      writes.push({ path, text });
    }
    return writes.length === 0 ? refuse("that change would not alter any registry file") : { ok: true, writes };
  }
}

const describe = (outline: Outline): string =>
  JSON.stringify([outline.repos, outline.groups.map((g) => [g.name, g.kind ?? null, g.members, g.uses])]);

const addingRepo = (name: string): Expectation => (o) => ({ ...o, repos: [...o.repos, name] });
const droppingRepo = (name: string): Expectation => (o) => ({ ...o, repos: o.repos.filter((repo) => repo !== name) });
const addingItem = (group: string, item: string): Expectation => (o) => ({
  ...o,
  groups: o.groups.map((g) => (g.name === group && !g.members.includes(item) ? { ...g, members: [...g.members, item] } : g)),
});
const droppingItem = (group: string, field: "members" | "uses", item: string): Expectation => (o) => ({
  ...o,
  groups: o.groups.map((g) => (g.name === group ? { ...g, [field]: g[field].filter((entry) => entry !== item) } : g)),
});
const unchanged: Expectation = (o) => o;

function groupsNamed(sources: Source[], name: string): Array<{ source: Source; group: Group }> {
  return sources.flatMap((source) => source.outline.groups.filter((g) => g.name === name).map((group) => ({ source, group })));
}

function locateRepo(sources: Source[], name: string): { ok: true; source: Source } | Failure {
  const found = sources.filter((source) => source.outline.repos.includes(name));
  if (found.length === 0) return refuse(`${name} isn't a repo in the registry`);
  if (found.length > 1) return refuse(`${name} is defined in more than one registry file; fix that by hand first`);
  return { ok: true, source: found[0]! };
}

function locateGroup(sources: Source[], name: string): { ok: true; source: Source; group: Group } | Failure {
  const found = groupsNamed(sources, name);
  if (found.length === 0) return refuse(`${name} isn't a group in the registry`);
  if (found.length > 1) return refuse(`${name} is defined in more than one registry file; fix that by hand first`);
  return { ok: true, ...found[0]! };
}

/** A `kind: domain` group in a domain file: where repos may be added, never an umbrella or a deployable. */
function locateDomain(sources: Source[], name: string): { ok: true; source: Source; group: Group } | Failure {
  const located = locateGroup(sources, name);
  if (!located.ok) return located;
  if (located.source.path === UMBRELLAS) return refuse(`${name} is an umbrella, not a domain. Pick the domain that owns the repo.`);
  if (located.group.kind !== "domain") return refuse(`${name} isn't a domain (its kind isn't domain). Pick the domain that owns the repo.`);
  return located;
}

const nameTaken = (sources: Source[], name: string): boolean =>
  sources.some(
    (source) => source.outline.repos.some((repo) => sameName(repo, name)) || source.outline.groups.some((g) => sameName(g.name, name)),
  );

function invalidNames(...names: string[]): string | undefined {
  const bad = names.find((name) => !isSlug(name));
  return bad === undefined ? undefined : `${shown(bad)} isn't a registry name ${PRODUCT.name} writes: use lower-case letters and digits joined by single hyphens`;
}

function planAddRepo(change: Extract<Change, { kind: "add-repo" }>, space: Workspace): Built {
  const { repo } = change;
  const problem = invalidNames(repo.name, repo.domain);
  if (problem) return refuse(problem);
  if (nameTaken(space.sources, repo.name)) return refuse(`${repo.name} is already a repo or group name in the registry`);
  const target = locateDomain(space.sources, repo.domain);
  if (!target.ok) return target;
  const path = target.source.path;
  const edited = inOrder(
    () => space.apply(path, (text) => addRepoEntry(path, text, repo), addingRepo(repo.name)),
    () => space.apply(path, (text) => addListItem(path, text, repo.domain, "members", repo.name), addingItem(repo.domain, repo.name)),
  );
  if (!edited.ok) return edited;
  return {
    ok: true,
    summary: [`Add repo ${repo.name} to domain ${repo.domain} (${shown(path)})`],
    title: `Add ${repo.name} to ${repo.domain}`,
    branchWords: `add-${repo.name}`,
  };
}

function planAddDomain(change: Extract<Change, { kind: "add-domain" }>, space: Workspace, tree: SourceTree): Built {
  const { domain, repos } = change;
  const names = repos.map((repo) => repo.name);
  const problem = invalidNames(domain.name, domain.umbrella, ...names);
  if (problem) return refuse(problem);
  const umbrella = groupsNamed(space.sources, domain.umbrella);
  if (umbrella.length !== 1 || umbrella[0]!.source.path !== UMBRELLAS) return refuse(`${domain.umbrella} isn't an umbrella in the registry`);
  const path = `${REGISTRY_ROOT}${domain.umbrella}/${domain.name}.yml`;
  if (!safePath(path)) return refuse(`${shown(path)} is not a path ${PRODUCT.name} will write`);
  const exists = space.sources.some((source) => sameName(source.path, path)) || tree.read(path) !== undefined;
  if (exists) return refuse(`${path} already exists`);
  const claimed = [domain.name, ...names];
  const taken = claimed.find((name, index) => nameTaken(space.sources, name) || claimed.findIndex((other) => sameName(other, name)) !== index);
  if (taken !== undefined) return refuse(`${taken} is already a repo or group name in the registry`);

  const umbrellas = space.sources.find((source) => source.path === UMBRELLAS);
  const eol = umbrellas?.text.includes("\r\n") ? "\r\n" : "\n";
  space.create(path, newDomainFile(domain, repos, eol), {
    repos: names,
    groups: [{ name: domain.name, kind: "domain", members: names, uses: [] }],
  });
  return {
    ok: true,
    summary: [
      `Add domain ${domain.name} under ${domain.umbrella} (${path})`,
      ...names.map((name) => `Add repo ${name} to domain ${domain.name} (${path})`),
    ],
    title: `Add domain ${domain.name}`,
    branchWords: `add-domain-${domain.name}`,
  };
}

function planEditRepo(change: Extract<Change, { kind: "edit-repo" }>, space: Workspace): Built {
  const problem = invalidNames(change.name);
  if (problem) return refuse(problem);
  const keys = REPO_FIELD_KEYS.filter(([prop]) => change.fields[prop] !== undefined).map(([, key]) => key);
  if (keys.length === 0) return refuse("there is nothing to change");
  const located = locateRepo(space.sources, change.name);
  if (!located.ok) return located;
  const path = located.source.path;
  const step = space.apply(path, (text) => setRepoFields(path, text, change.name, change.fields), unchanged);
  if (!step.ok) return step;
  return {
    ok: true,
    summary: [`Edit repo ${change.name}: ${keys.join(", ")} (${shown(path)})`],
    title: `Edit ${change.name}`,
    branchWords: `edit-${change.name}`,
  };
}

function planMoveRepo(change: Extract<Change, { kind: "move-repo" }>, space: Workspace): Built {
  const { name, to, repo } = change;
  const problem = invalidNames(name, to);
  if (problem) return refuse(problem);
  if (repo.name !== name) return refuse("the entry to move doesn't match the repo's name");
  const located = locateRepo(space.sources, name);
  if (!located.ok) return located;
  if (located.source.path === UMBRELLAS) return refuse(`${name} is defined in ${UMBRELLAS}, which ${PRODUCT.name} doesn't change; move it by hand`);
  const target = locateDomain(space.sources, to);
  if (!target.ok) return target;
  const owners = space.sources.flatMap((source) =>
    source.outline.groups.filter((g) => g.kind === "domain" && g.members.includes(name)).map((group) => ({ source, group })),
  );
  if (owners.length > 1) return refuse(`${name} is listed by more than one domain; fix that by hand first`);
  const owner = owners[0];
  if (owner?.source.path === UMBRELLAS) return refuse(`${name} is listed by an umbrella in ${UMBRELLAS}, which ${PRODUCT.name} doesn't change; move it by hand`);
  if (owner?.group.name === to) return refuse(`${name} is already in ${to}`);

  const repoPath = located.source.path;
  const targetPath = target.source.path;
  const edited = inOrder(
    () => space.apply(repoPath, (text) => removeRepoEntry(repoPath, text, name), droppingRepo(name)),
    () =>
      owner
        ? space.apply(
            owner.source.path,
            (text) => removeListItem(owner.source.path, text, owner.group.name, "members", name),
            droppingItem(owner.group.name, "members", name),
          )
        : { ok: true },
    () => space.apply(targetPath, (text) => addRepoEntry(targetPath, text, repo), addingRepo(name)),
    () => space.apply(targetPath, (text) => addListItem(targetPath, text, to, "members", name), addingItem(to, name)),
  );
  if (!edited.ok) return edited;
  return {
    ok: true,
    summary: [
      `Remove repo ${name} (${shown(repoPath)})`,
      ...(owner ? [`Remove ${name} from ${owner.group.name} members (${shown(owner.source.path)})`] : []),
      `Add repo ${name} to domain ${to} (${shown(targetPath)})`,
    ],
    title: `Move ${name} to ${to}`,
    branchWords: `move-${name}`,
  };
}

function planRemoveRepo(change: Extract<Change, { kind: "remove-repo" }>, space: Workspace): Built {
  const { name } = change;
  const problem = invalidNames(name);
  if (problem) return refuse(problem);
  const located = locateRepo(space.sources, name);
  if (!located.ok) return located;
  const summary = [`Remove repo ${name} (${shown(located.source.path)})`];
  const removal = space.apply(located.source.path, (text) => removeRepoEntry(located.source.path, text, name), droppingRepo(name));
  if (!removal.ok) return removal;
  for (const source of space.sources) {
    for (const group of source.outline.groups) {
      for (const field of ["members", "uses"] as const) {
        if (!group[field].includes(name)) continue;
        const step = space.apply(source.path, (text) => removeListItem(source.path, text, group.name, field, name), droppingItem(group.name, field, name));
        if (!step.ok) return step;
        summary.push(`Remove ${name} from ${shown(group.name)} ${field} (${shown(source.path)})`);
      }
    }
  }
  return { ok: true, summary, title: `Remove ${name}`, branchWords: `remove-${name}` };
}

function planEditDomain(change: Extract<Change, { kind: "edit-domain" }>, space: Workspace): Built {
  const { name, description } = change;
  const problem = invalidNames(name);
  if (problem) return refuse(problem);
  const located = locateGroup(space.sources, name);
  if (!located.ok) return located;
  if (located.source.path === UMBRELLAS) return refuse(`${name} is an umbrella, which ${PRODUCT.name} doesn't edit`);
  if (located.group.kind !== "domain") return refuse(`${name} isn't a domain (its kind isn't domain), which ${PRODUCT.name} doesn't edit`);
  const path = located.source.path;
  const step = space.apply(path, (text) => setGroupDescription(path, text, name, description), unchanged);
  if (!step.ok) return step;
  return {
    ok: true,
    summary: [`Edit domain ${name} description (${shown(path)})`],
    title: `Edit domain ${name}`,
    branchWords: `edit-domain-${name}`,
  };
}

/**
 * The file writes, summary lines, pull request title and branch words for `change` against the registry files in
 * `tree`. Refuses (writing nothing) when the registry's layout is unknown, a file uses YAML the editor doesn't handle,
 * the target isn't one Rad Agent may change, or a written file doesn't read back as intended.
 */
export function planChange(change: Change, tree: SourceTree): Plan {
  const loaded = loadSources(tree);
  if (!loaded.ok) return loaded;
  const space = new Workspace(loaded.sources);
  const built = build(change, space, tree);
  if (!built.ok) return built;
  const written = space.writes();
  if (!written.ok) return written;
  return { ok: true, plan: { writes: written.writes, summary: built.summary, title: built.title, branchWords: built.branchWords } };
}

function build(change: Change, space: Workspace, tree: SourceTree): Built {
  switch (change.kind) {
    case "add-repo":
      return planAddRepo(change, space);
    case "add-domain":
      return planAddDomain(change, space, tree);
    case "edit-repo":
      return planEditRepo(change, space);
    case "move-repo":
      return planMoveRepo(change, space);
    case "remove-repo":
      return planRemoveRepo(change, space);
    case "edit-domain":
      return planEditDomain(change, space);
  }
}

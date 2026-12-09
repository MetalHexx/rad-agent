/**
 * Rad Agent's own rules for entries it writes, with fix-it wording. These are stricter than the registry's contract
 * (which sets no limit on a description, for one), so they apply only to what Rad Agent writes and never to reads.
 */
import { remoteIdentity } from "./identity.js";
import { BRANCH, GITHUB, OWNER_TEAM, REMOTE, validGithub } from "./model.js";
import { sanitizeRegistryText } from "./text.js";
import type { RegistryIndex } from "./tree.js";
import { PRODUCT } from "../product.js";

export const WRITTEN_DESCRIPTION_MAX = 500;
/** The registry's slug rule, for every new name Rad Agent writes. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const MAX_NAME = 200;
/** What lists and search show of a description. */
const LISTED_DESCRIPTION = 160;
const MAX_PROBLEM_TEXT = 600;
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

export interface RepoFields {
  name: string;
  github: string;
  remote: string;
  defaultBranch: string;
  description: string;
}
export interface RepoDraft extends RepoFields {
  domain: string;
}
export type RepoEdit = Partial<Pick<RepoFields, "github" | "remote" | "defaultBranch" | "description">>;
export interface DomainDraft {
  name: string;
  umbrella: string;
  description: string;
  ownerTeam?: string;
}
export interface Problem {
  field: string;
  fix: string;
}

const lower = (text: string): string => text.toLowerCase();
const problem = (field: string, fix: string): Problem => ({ field, fix });

/** Lower-case, every run outside a-z0-9 becomes one hyphen, hyphens at the edges trimmed. */
export function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

const isSlug = (text: string): boolean => SLUG.test(text) && text.length <= MAX_NAME;
const taken = (index: RegistryIndex, name: string): boolean => index.repo(name) !== undefined || index.group(name) !== undefined;

/** The name for a new repo: the repo's own name as a slug, else `owner-name`, else none when neither fits or both are taken. */
export function slugFor(github: string, index: RegistryIndex): string | undefined {
  const [owner = "", name = ""] = github.split("/");
  for (const candidate of [slugify(name), slugify(`${owner}-${name}`)]) {
    if (isSlug(candidate) && !taken(index, candidate)) return candidate;
  }
  return undefined;
}

function checkWritable(field: string, text: string): Problem[] {
  return HIDDEN.test(text.replace(/[\n\r]/g, ""))
    ? [problem(field, "has control or invisible characters, which a reviewer would not see. Remove them.")]
    : [];
}

/** A description Rad Agent writes: not empty, one line, visible characters, at most 500 characters. */
export function checkDescription(text: string): Problem[] {
  const trimmed = text.trim();
  if (trimmed === "") return [problem("description", "is empty. Say in one line what the repo is for.")];
  const problems: Problem[] = [];
  if (LINE_BREAK.test(trimmed)) problems.push(problem("description", "has more than one line. Use a single line."));
  problems.push(...checkWritable("description", trimmed));
  const length = [...trimmed].length;
  if (length > WRITTEN_DESCRIPTION_MAX) {
    problems.push(
      problem(
        "description",
        `${length} characters, over ${PRODUCT.name}'s limit of ${WRITTEN_DESCRIPTION_MAX}. Shorten it, keeping the key point in the first ${LISTED_DESCRIPTION} characters, which is all lists and search show.`,
      ),
    );
  }
  return problems;
}

function checkName(name: string, github: string | undefined, index: RegistryIndex): Problem[] {
  if (!isSlug(name)) {
    return [problem("name", `must be lower-case letters and digits in words joined by single hyphens, at most ${MAX_NAME} characters, like widget or acme-widget.`)];
  }
  if (!taken(index, name)) return [];
  const example = github !== undefined && GITHUB.test(github) ? slugify(github.replace("/", "-")) : "";
  const fallback = isSlug(example) ? `, like ${example}` : "";
  return [problem("name", `${sanitizeRegistryText(name, MAX_NAME)} is already a repo or group name. Use the registry's fallback, the owner and name joined by a hyphen${fallback}.`)];
}

function checkBranch(branch: string): Problem[] {
  if (branch === "") return [problem("default_branch", "is empty. Give the repo's default branch, like main.")];
  if (!BRANCH.test(branch) || HIDDEN.test(branch)) {
    return [problem("default_branch", "must be a branch name with no spaces, control or invisible characters, at most 255 characters.")];
  }
  return [];
}

/** `github` and `remote` formats, uniqueness (ignoring `self`), and that the two name the same repo. */
function checkLocation(github: string, remote: string, self: string | undefined, index: RegistryIndex, check: { github: boolean; remote: boolean }): Problem[] {
  const problems: Problem[] = [];
  const githubOk = GITHUB.test(github) && validGithub(github);
  const remoteOk = REMOTE.test(remote);
  if (check.github) {
    if (!githubOk) problems.push(problem("github", "must be owner/name as GitHub writes it, like Acme/widget, and the name cannot end in .git."));
    else {
      const other = index.repoByGithub(github);
      if (other && (self === undefined || lower(other.name) !== lower(self))) {
        problems.push(problem("github", `another registry repo (${sanitizeRegistryText(other.name, MAX_NAME)}) already has this GitHub repo. A GitHub repo can be listed once.`));
      }
    }
  }
  if (check.remote && !remoteOk) {
    problems.push(problem("remote", "must be a GitHub address, https://github.com/owner/name or git@github.com:owner/name."));
  }
  if (githubOk && remoteOk && remoteIdentity(remote) !== lower(github)) {
    problems.push(problem(check.github ? "github" : "remote", "github and remote must name the same repo. Change one so they agree."));
  }
  return problems;
}

/** The target-domain rule: a domain under an umbrella, not an umbrella or a deployable. */
export function checkDomainOf(domain: string, index: RegistryIndex): Problem[] {
  const group = index.group(domain);
  if (!group) return [problem("domain", "isn't a domain in the registry. Browse the registry for one, or add the domain first.")];
  if (group.kind !== "domain" || index.isDeployable(group) || group.parent === undefined) {
    return [problem("domain", "must be a domain under an umbrella, not an umbrella or a deployable. Pick the domain that owns the repo.")];
  }
  return [];
}

/** A new repo: every rule. */
export function checkRepo(draft: RepoDraft, index: RegistryIndex): Problem[] {
  return [
    ...checkName(draft.name, draft.github, index),
    ...checkLocation(draft.github, draft.remote, undefined, index, { github: true, remote: true }),
    ...checkBranch(draft.defaultBranch),
    ...checkDescription(draft.description),
    ...checkDomainOf(draft.domain, index),
  ];
}

/** An edit: only the fields in `edit`. A field left alone is never re-checked, and an edit never changes the name or the domain. */
export function checkRepoEdit(current: RepoFields, edit: RepoEdit, index: RegistryIndex): Problem[] {
  const problems: Problem[] = [];
  if (edit.description !== undefined) problems.push(...checkDescription(edit.description));
  if (edit.github !== undefined || edit.remote !== undefined) {
    problems.push(
      ...checkLocation(edit.github ?? current.github, edit.remote ?? current.remote, current.name, index, {
        github: edit.github !== undefined,
        remote: edit.remote !== undefined,
      }),
    );
  }
  if (edit.defaultBranch !== undefined) problems.push(...checkBranch(edit.defaultBranch));
  return problems;
}

/** A new domain: every rule. */
export function checkDomain(draft: DomainDraft, index: RegistryIndex): Problem[] {
  const problems = checkName(draft.name, undefined, index);
  const umbrella = index.umbrellas().some((group) => lower(group.name) === lower(draft.umbrella));
  if (!umbrella) problems.push(problem("umbrella", "isn't an umbrella in the registry. Browse the registry for the umbrella this domain belongs under."));
  if (draft.ownerTeam !== undefined && !OWNER_TEAM.test(draft.ownerTeam)) {
    problems.push(problem("owner_team", "must be a GitHub team as org/team-slug, like acme/platform."));
  }
  problems.push(...checkDescription(draft.description));
  return problems;
}

/** What the agent is told when a write is refused. Nothing is written, and every line says which field to fix. */
export function problemsAnswer(problems: Problem[]): string {
  const lines = problems.map((p) => `- ${sanitizeRegistryText(p.field, 60)}: ${sanitizeRegistryText(p.fix, MAX_PROBLEM_TEXT)}`);
  return ["Nothing was saved. Fix these and call again:", ...lines].join("\n");
}

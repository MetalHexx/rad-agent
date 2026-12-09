/**
 * Every text the write flow shows the person (dialog titles and messages) or the agent (results, guidance, refusals).
 * Names, `github`, `remote`, branches and descriptions come from the agent, a folder's git files or the registry, so
 * none reaches a dialog or an answer except through `sanitizeRegistryText`; the shell never formats one itself.
 */
import type { DomainDraft, RepoDraft, RepoEdit, RepoFields } from "./checks.js";
import { quoteRegistryText, sanitizeRegistryText } from "./text.js";

const MAX_NAME = 200;
const MAX_GITHUB = 140;
const MAX_LONG = 300;
const MAX_BRANCH = 255;
const MAX_DESCRIPTION = 500;
const MAX_PROBLEM = 300;

const name = (text: string): string => sanitizeRegistryText(text, MAX_NAME);
const quoted = (text: string): string => quoteRegistryText(text, MAX_NAME);

export const WRITE_NO_UI = "Registry writes need the person at the keyboard; nothing was done.";
export const WRITE_FAILED = "The registry write could not be completed; nothing was saved.";
export const DECLINED = "The person declined; nothing was saved.";
export const UNSAFE_PATH = "That path has characters that can't be shown safely; nothing was done.";
export const NO_PORT_CHANGE = "Changing the shared registry needs a pull request, which this build can't make yet.";
export const NO_PORT_SHARE = "Sharing an entry needs a pull request, which this build can't make yet.";
export const NO_PORT_CHECK = "Checking a pull request is not available in this build yet.";
export const NO_PORT_MERGE = "Merging a pull request is not available in this build yet.";
export const NAME_CHANGE = "Nothing was changed: changing a name isn't something Rad Agent does, because other entries refer to it by name.";

const refused = (words: string): string => `Nothing was changed: ${words}.`;
export const REFUSE_GROUP_EDIT = refused("umbrellas and deployables are changed by the registry's owner, by hand");
export const REFUSE_SHARED_DOMAIN_REMOVE = refused("removing a shared domain isn't something Rad Agent does; ask the registry's owner");
export const REFUSE_PERSONAL_OVER_SHARED = refused("a personal entry can't change a shared one");

export const usageAnswer = (action: string, needs: string): string => `Usage: repo_registry_write with action ${action} needs ${needs}.`;

export const unknownRepoAnswer = (repo: string): string =>
  `No repo named ${quoteRegistryText(repo, 100)} in the registry. Use repo_registry_search to find the right name.`;

export const unknownDomainAnswer = (domain: string): string =>
  `No domain named ${quoteRegistryText(domain, 100)} in the registry. Use repo_registry_browse to find the right name.`;

export const waitingAnswer = (entry: string, number: number): string =>
  `${quoted(entry)} is waiting on pull request #${number}; change it there, or wait until it is resolved. Nothing was changed.`;

export const shareBlockedAnswer = (entry: string, number: number): string =>
  `Nothing was done: ${quoted(entry)}'s domain is waiting on pull request #${number}; wait for pull request #${number} to resolve first.`;

export const notPersonalAnswer = (entry: string): string => `Nothing was done: ${quoted(entry)} is not a personal entry, so there is nothing to share.`;

export const holdsReposAnswer = (domain: string): string =>
  `Nothing was changed: ${quoted(domain)} still holds personal repos; move or remove them first.`;

export const saveProblemAnswer = (problem: string): string => `Nothing was saved: ${sanitizeRegistryText(problem, MAX_PROBLEM)}`;

export const noDraftAnswer = (problem: string): string =>
  `Couldn't draft the repo from that folder: ${sanitizeRegistryText(problem, MAX_PROBLEM)}. Pass github, remote and default_branch instead, with domain and description. Nothing was saved.`;

const shareHint = (canShare: boolean, kind: "repo" | "domain", entry: string): string =>
  canShare ? ` To share it, call repo_registry_write with action share and ${kind} ${quoted(entry)}.` : "";

const personalMarks = "repo_registry_show and repo_registry_browse mark it personal.";

export const savedRepoAnswer = (draft: RepoDraft, canShare: boolean): string =>
  `Added ${quoted(draft.name)} as a personal repo in ${quoted(draft.domain)}; it stays on this machine. ${personalMarks}${shareHint(canShare, "repo", draft.name)}`;

export const savedDomainAnswer = (draft: DomainDraft, canShare: boolean): string =>
  `Added ${quoted(draft.name)} as a personal domain under ${quoted(draft.umbrella)}; it stays on this machine. ${personalMarks} Add repos to it with action add and domain ${quoted(draft.name)}.${shareHint(canShare, "domain", draft.name)}`;

export const changedRepoAnswer = (repo: string, what: "edited" | "moved" | "removed"): string =>
  `${quoted(repo)} was ${what} in the personal registry on this machine.`;

export const changedDomainAnswer = (domain: string, what: "edited" | "removed"): string =>
  `${quoted(domain)} was ${what} in the personal registry on this machine.`;

const guidance = {
  domain:
    "Ask the person which domain it belongs in; repo_registry_browse lists them. For a new domain under an existing umbrella, add it first with add_domain and keep it personal, because sharing the repo later carries the new domain in the same pull request.",
  description: `Write the description from the repo's README, with the most useful words first, at most ${MAX_DESCRIPTION} characters.`,
  umbrella: "Ask the person which umbrella it belongs under; repo_registry_browse with no domain lists them.",
  location: "Pass remote and default_branch when the folder doesn't give them.",
};

const shown = (rows: Array<[string, string | undefined, number]>): string[] =>
  rows.flatMap(([label, value, max]) => (value === undefined ? [] : [`- ${label}: ${quoteRegistryText(value, max)}`]));

/** What `add` still lacks: the draft so far, what is missing, and how to get it. Nothing has been saved. */
export function repoMissingAnswer(draft: Partial<RepoDraft>, missing: string[]): string {
  const lines = [
    "Nothing was saved yet. The draft so far:",
    ...shown([
      ["repo", draft.name, MAX_NAME],
      ["github", draft.github, MAX_GITHUB],
      ["remote", draft.remote, MAX_LONG],
      ["default_branch", draft.defaultBranch, MAX_BRANCH],
      ["domain", draft.domain, MAX_NAME],
      ["description", draft.description, MAX_DESCRIPTION],
    ]),
    `Still needed: ${missing.join(", ")}.`,
  ];
  if (missing.includes("domain")) lines.push(guidance.domain);
  if (missing.includes("description")) lines.push(guidance.description);
  if (missing.includes("remote") || missing.includes("default_branch")) lines.push(guidance.location);
  lines.push("Call repo_registry_write with action add again with these; the person is asked to confirm before anything is saved.");
  return lines.join("\n");
}

/** What `add_domain` still lacks. Nothing has been saved. */
export function domainMissingAnswer(draft: Partial<DomainDraft>, missing: string[]): string {
  const lines = [
    "Nothing was saved yet. The draft so far:",
    ...shown([
      ["domain", draft.name, MAX_NAME],
      ["umbrella", draft.umbrella, MAX_NAME],
      ["owner_team", draft.ownerTeam, MAX_LONG],
      ["description", draft.description, MAX_DESCRIPTION],
    ]),
    `Still needed: ${missing.join(", ")}.`,
  ];
  if (missing.includes("umbrella")) lines.push(guidance.umbrella);
  if (missing.includes("description")) lines.push("Say in one line what the domain is for, at most 500 characters.");
  lines.push("Call repo_registry_write with action add_domain again with these; the person is asked to confirm before anything is saved.");
  return lines.join("\n");
}

const waitingNote = (number: number): string => `Its domain is waiting on pull request #${number}, so it can only be kept personal for now.`;

/** The dialog title for a new repo: every field, then the pending-domain note when it applies. */
export function repoPreview(draft: RepoDraft, pendingDomain?: number): string[] {
  return [
    "Add this repo to the registry?",
    `Name: ${name(draft.name)}`,
    `Domain: ${name(draft.domain)}`,
    `GitHub: ${sanitizeRegistryText(draft.github, MAX_GITHUB)}`,
    `Remote: ${sanitizeRegistryText(draft.remote, MAX_LONG)}`,
    `Default branch: ${sanitizeRegistryText(draft.defaultBranch, MAX_BRANCH)}`,
    `Description: ${sanitizeRegistryText(draft.description, MAX_DESCRIPTION)}`,
    ...(pendingDomain !== undefined ? [waitingNote(pendingDomain)] : []),
  ];
}

/** The dialog title for a new domain. */
export function domainPreview(draft: DomainDraft): string[] {
  return [
    "Add this domain to the registry?",
    `Name: ${name(draft.name)}`,
    `Umbrella: ${name(draft.umbrella)}`,
    ...(draft.ownerTeam !== undefined ? [`Owner team: ${sanitizeRegistryText(draft.ownerTeam, MAX_LONG)}`] : []),
    `Description: ${sanitizeRegistryText(draft.description, MAX_DESCRIPTION)}`,
  ];
}

/** A confirm dialog: its title and its message. */
export interface Change {
  title: string;
  message: string;
}

const row = (label: string, from: string, to: string): string => `${label}: ${from} -> ${to}`;

/** Only the fields being changed, each as `before -> after`. */
export function editRepoChange(before: RepoFields, edit: RepoEdit): Change {
  const rows: string[] = [];
  if (edit.github !== undefined) rows.push(row("GitHub", sanitizeRegistryText(before.github, MAX_GITHUB), sanitizeRegistryText(edit.github, MAX_GITHUB)));
  if (edit.remote !== undefined) rows.push(row("Remote", sanitizeRegistryText(before.remote, MAX_LONG), sanitizeRegistryText(edit.remote, MAX_LONG)));
  if (edit.defaultBranch !== undefined) {
    rows.push(row("Default branch", sanitizeRegistryText(before.defaultBranch, MAX_BRANCH), sanitizeRegistryText(edit.defaultBranch, MAX_BRANCH)));
  }
  if (edit.description !== undefined) {
    rows.push(row("Description", sanitizeRegistryText(before.description, MAX_DESCRIPTION), sanitizeRegistryText(edit.description, MAX_DESCRIPTION)));
  }
  return { title: `Change ${name(before.name)}?`, message: rows.join("\n") };
}

export function moveRepoChange(repo: string, from: string, to: string): Change {
  return { title: `Move ${name(repo)}?`, message: row("Domain", from === "" ? "none" : name(from), name(to)) };
}

export function removeRepoChange(repo: string, domain: string, description: string): Change {
  const where = domain === "" ? "" : ` from ${name(domain)}`;
  return {
    title: `Remove ${name(repo)}?`,
    message: `Remove ${name(repo)}${where} in your personal registry on this machine.\nDescription: ${sanitizeRegistryText(description, MAX_DESCRIPTION)}`,
  };
}

export function editDomainChange(domain: string, before: string, after: string): Change {
  return {
    title: `Change ${name(domain)}?`,
    message: row("Description", sanitizeRegistryText(before, MAX_DESCRIPTION), sanitizeRegistryText(after, MAX_DESCRIPTION)),
  };
}

export function removeDomainChange(domain: string, description: string): Change {
  return {
    title: `Remove ${name(domain)}?`,
    message: `Remove the domain ${name(domain)} from your personal registry on this machine.\nDescription: ${sanitizeRegistryText(description, MAX_DESCRIPTION)}`,
  };
}

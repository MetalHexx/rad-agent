/**
 * Every text the write flow shows the person (dialog titles and messages) or the agent (results, guidance, refusals).
 * Names, `github`, `remote`, branches and descriptions come from the agent, a folder's git files or the registry, so
 * none reaches a dialog or an answer except through `sanitizeRegistryText`; the shell never formats one itself.
 */
import type { FolderPlan, NoFolderWhy } from "./bind.js";
import type { DomainDraft, RepoDraft, RepoEdit, RepoFields } from "./checks.js";
import { ownershipWords, type Ownership } from "./codeowners.js";
import type { ChecksState } from "./github.js";
import type { ProposeFailure } from "./propose.js";
import type { BranchOutcome } from "./pulls.js";
import { MAX_REASON, dataBlock, quoteRegistryText, safeDisplayPath, sanitizeRegistryText } from "./text.js";
import { PRODUCT } from "../product.js";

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
export const NAME_CHANGE = `Nothing was changed: changing a name isn't something ${PRODUCT.name} does, because other entries refer to it by name.`;

const refused = (words: string): string => `Nothing was changed: ${words}.`;
export const REFUSE_GROUP_EDIT = refused("umbrellas and deployables are changed by the registry's owner, by hand");
export const REFUSE_SHARED_DOMAIN_REMOVE = refused(`removing a shared domain isn't something ${PRODUCT.name} does; ask the registry's owner`);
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

const shareHint = (kind: "repo" | "domain", entry: string): string =>
  ` To share it, call repo_registry_write with action share and ${kind} ${quoted(entry)}.`;

const personalMarks = "repo_registry_show and repo_registry_browse mark it personal.";

export const savedRepoAnswer = (draft: RepoDraft, canShare: boolean): string =>
  `Added ${quoted(draft.name)} as a personal repo in ${quoted(draft.domain)}; it stays on this machine. ${personalMarks}${canShare ? shareHint("repo", draft.name) : ""}`;

/** What happened to the folder an add offered to record. */
export type FolderOutcome = { kind: "recorded"; path: string } | { kind: "not-recorded"; why: NoFolderWhy | "write" };

const NO_FOLDER: Record<NoFolderWhy | "write", string> = {
  worktree: "you are in a worktree and its main checkout can't be found",
  unsafe: "its path can't be shown safely",
  unverified: "it can't be confirmed as this repo",
  bindings: "the bindings file can't be read",
  write: "the bindings file could not be written",
};

/** One line for the agent after an add: the folder is recorded as where the repo lives, or it was not and why. */
export function folderAnswer(outcome: FolderOutcome, repo: string): string {
  if (outcome.kind === "not-recorded") {
    return `No folder was recorded for ${quoted(repo)} (${NO_FOLDER[outcome.why]}); repo_registry_bind records one later, after the person confirms.`;
  }
  const shown = safeDisplayPath(outcome.path);
  return shown === undefined
    ? `The folder is recorded as where ${quoted(repo)} lives on this machine.`
    : `The folder "${shown}" is recorded as where ${quoted(repo)} lives on this machine.`;
}

export const savedDomainAnswer = (draft: DomainDraft): string =>
  `Added ${quoted(draft.name)} as a personal domain under ${quoted(draft.umbrella)}; it stays on this machine. ${personalMarks} Add repos to it with action add and domain ${quoted(draft.name)}.${shareHint("domain", draft.name)}`;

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

/** The dialog line about the folder an add records, for the person: unquoted, and only a path that can be shown whole. */
function folderLine(plan: FolderPlan, repo: string): string {
  if (plan.kind === "none") return `No folder will be recorded: ${NO_FOLDER[plan.why]}.`;
  const shown = safeDisplayPath(plan.path);
  if (shown === undefined) return `No folder will be recorded: ${NO_FOLDER.unsafe}.`;
  const where = plan.worktree ? `${shown} (the main checkout; you are in a worktree)` : shown;
  const old = plan.replaces === undefined ? undefined : safeDisplayPath(plan.replaces);
  const replaces = plan.replaces === undefined ? "" : old === undefined ? " It replaces the folder recorded for it now." : ` It replaces the folder recorded for it now, ${old}.`;
  return `Folder: ${where} will be recorded as where ${name(repo)} lives on this machine once the entry is saved.${replaces}`;
}

/** The dialog title for a new repo: every field, the folder line when there is one, then the pending-domain note when it applies. */
export function repoPreview(draft: RepoDraft, pendingDomain?: number, folder?: FolderPlan): string[] {
  return [
    "Add this repo to the registry?",
    `Name: ${name(draft.name)}`,
    `Domain: ${name(draft.domain)}`,
    `GitHub: ${sanitizeRegistryText(draft.github, MAX_GITHUB)}`,
    `Remote: ${sanitizeRegistryText(draft.remote, MAX_LONG)}`,
    `Default branch: ${sanitizeRegistryText(draft.defaultBranch, MAX_BRANCH)}`,
    `Description: ${sanitizeRegistryText(draft.description, MAX_DESCRIPTION)}`,
    ...(folder !== undefined ? [folderLine(folder, draft.name)] : []),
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

// ---- shared changes ----

const MAX_LISTED = 5;
const MAX_FILES_SHOWN = 8;
const MAX_FILE = 200;
const MAX_TEXT = 400;
const MAX_LABEL = 80;

export const NO_REGISTRY = "No registry is connected, so nothing was done.";
export const SHARE_DECLINED = "The person declined; nothing was sent to GitHub and nothing was saved.";
export const OPEN_DECLINED = "The person declined; nothing was pushed or saved.";
export const CHECK_DECLINED = "The person declined; nothing was checked.";
export const MERGE_DECLINED = "The person declined; nothing was merged.";

export const KEEP_CLOSED = "Keep it personal";
export const DROP_CLOSED = "Drop it";
export const LATER_CLOSED = "Decide later";

const link = (url: string): string => sanitizeRegistryText(url, MAX_TEXT);
const pull = (number: number): string => `Pull request #${number}`;

/** One sentence from untrusted words: sanitized, capped and ended with a full stop. */
function sentence(text: string): string {
  const clean = sanitizeRegistryText(text, MAX_TEXT);
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

const plainList = (items: string[], max: number): string => {
  const shownItems = items.slice(0, max).map((item) => sanitizeRegistryText(item, MAX_FILE));
  return items.length > max ? `${shownItems.join(", ")} (+${items.length - max} more)` : shownItems.join(", ");
};

const quotedList = (items: string[]): string => {
  const listed = items.slice(0, MAX_LISTED).map(quoted).join(", ");
  return items.length > MAX_LISTED ? `${listed} and ${items.length - MAX_LISTED} more` : listed;
};

// What the first confirm shows, one line per effect.

export const addRepoLines = (draft: RepoDraft): string[] => ["Add a repo to the shared registry:", ...repoPreview(draft).slice(1)];

export const addDomainLines = (draft: DomainDraft, repos: string[]): string[] => [
  "Add a domain to the shared registry:",
  ...domainPreview(draft).slice(1),
  ...(repos.length > 0 ? [`Repos: ${plainList(repos, MAX_FILES_SHOWN)}`] : []),
];

export const editRepoLines = (before: RepoFields, edit: RepoEdit): string[] => [
  `Change ${name(before.name)} in the shared registry:`,
  ...editRepoChange(before, edit).message.split("\n"),
];

export const moveRepoLines = (repo: string, from: string, to: string): string[] => [
  `Move ${name(repo)} in the shared registry:`,
  ...moveRepoChange(repo, from, to).message.split("\n"),
];

export const removeRepoLines = (repo: string): string[] => [`Remove ${name(repo)} from the shared registry.`];

export const editDomainLines = (domain: string, before: string, after: string): string[] => [
  `Change the description of ${name(domain)} in the shared registry:`,
  ...editDomainChange(domain, before, after).message.split("\n"),
];

/** The confirm that comes before any request to GitHub. */
export function proposeConsent(lines: string[]): Change {
  return {
    title: "Propose this change to the shared registry?",
    message: [...lines, "This contacts GitHub and runs the registry's own checks on this machine; nothing is published until you confirm again."].join("\n"),
  };
}

/** The question the person is asked for the reason a shared change goes in the pull request. Blank, or no answer, means none. */
export const REASON_PROMPT = "Why are you proposing this? (optional, Enter to skip)";

/** What the person typed as the reason, ready for the pull request, or `undefined` when they gave none. */
export function reasonOf(typed: string | undefined): string | undefined {
  const clean = typed === undefined ? "" : sanitizeRegistryText(typed, MAX_REASON);
  return clean === "" ? undefined : clean;
}

/** The confirm that comes before anything is pushed: what the pull request holds, the person's reason, its files and who reviews it. */
export function openConfirm(prepared: { plan: { summary: string[] }; files: string[]; ownership: Ownership }, reason?: string): Change {
  const { ownsAll } = prepared.ownership;
  const why = reasonOf(reason);
  return {
    title: ownsAll ? "Open this pull request?" : "Open this pull request? You don't own every file it touches.",
    message: [
      ...prepared.plan.summary.map((line) => sanitizeRegistryText(line, MAX_LONG)),
      ...(why !== undefined ? [`Reason: ${why}`] : []),
      `Files: ${plainList(prepared.files, MAX_FILES_SHOWN)}`,
      ownershipWords(prepared.ownership),
    ].join("\n"),
  };
}

const KEEP_PERSONAL_OFFER = "You can offer to keep it personal instead.";
const OFFERS_PERSONAL = new Set<ProposeFailure["step"]>(["git", "access", "sign-in", "identity"]);

/**
 * Why the change could not be prepared, in the step's own words. The registry's own validation output stays inside a
 * data block, because it is whatever its scripts printed.
 */
export function prepareFailureAnswer(failure: ProposeFailure, canKeepPersonal: boolean): string {
  const lines = [`Nothing was pushed or saved. Couldn't prepare the pull request: ${sentence(failure.text)}`];
  if (failure.step === "validate") {
    if (failure.output && failure.output.length > 0) lines.push(dataBlock(failure.output.map((line) => sanitizeRegistryText(line, MAX_LONG))));
    lines.push("Revise the entry and call again.");
  } else if (canKeepPersonal && OFFERS_PERSONAL.has(failure.step)) {
    lines.push(KEEP_PERSONAL_OFFER);
  }
  return lines.join("\n");
}

/** The push or the pull request failed; the failure text says whether the branch reached GitHub. */
export const openFailureAnswer = (failure: ProposeFailure): string =>
  `Couldn't open the pull request: ${sentence(failure.text)} Nothing was saved on this machine.`;

/** The pull request is open. `standIn` is the personal copy it replaces: the entries' names and any problem saving them, or absent when none is kept. */
export function openedAnswer(o: {
  number: number;
  url: string;
  ownsAll: boolean;
  standIn?: { names: string[]; problem?: string };
}): string {
  const lines = [`${pull(o.number)}: ${link(o.url)}`, "Offer the person this link."];
  lines.push(
    o.ownsAll
      ? `They own every file, so once its checks pass you may offer to merge it: repo_registry_write with action merge and pr ${o.number}.`
      : "A code owner reviews and merges it.",
  );
  if (!o.standIn) {
    lines.push("The pull request isn't tracked after this, and the shared entry is unchanged until it merges and the registry republishes.");
  } else if (o.standIn.problem !== undefined) {
    lines.push(`The personal stand-in for ${quotedList(o.standIn.names)} couldn't be saved (${sanitizeRegistryText(o.standIn.problem, MAX_PROBLEM)}), so nothing here waits on it.`);
  } else {
    lines.push(
      `${quotedList(o.standIn.names)} stays personal on this machine, waiting on it. To see where it stands: repo_registry_write with action check and pr ${o.number}.`,
    );
  }
  return lines.join("\n");
}

export const checkConsent = (number: number): Change => ({
  title: `Check pull request #${number} on GitHub?`,
  message: "This contacts GitHub with your sign-in to read the pull request and its checks; nothing is changed.",
});

/** A failed read of a pull request: the engine's fixed words, with the link. */
export const pullFailureAnswer = (text: string, url: string): string => `${sentence(text)} ${link(url)}`;

const checksRunning = (number: number, total: number, url: string): string =>
  `${pull(number)} is open and its checks are still running (${total} so far). ${link(url)}`;

/** An open pull request's checks, worded for the agent: tool-call guidance, failed names inside a data block. */
export function checkOpenAnswer(number: number, url: string, checks: ChecksState): string {
  if (checks.kind === "passed") {
    return `${pull(number)} is open and its checks passed (${checks.total}). If the person owns its files, you may offer to merge it: repo_registry_write with action merge and pr ${number}. ${link(url)}`;
  }
  if (checks.kind === "pending") return checksRunning(number, checks.total, url);
  return [`${pull(number)} is open, but these checks failed:`, dataBlock(checks.failed.map((check) => sanitizeRegistryText(check, MAX_LONG))), link(url)].join("\n");
}

/** The same outcome worded for the person reading a `/repo-registry` notice: plain words, no tool names or data block. */
export function checkOpenWords(number: number, url: string, checks: ChecksState): string {
  if (checks.kind === "passed") {
    return `${pull(number)} is open and its checks passed (${checks.total}). If you own its files, ask the agent to merge it, or merge it on GitHub. ${link(url)}`;
  }
  if (checks.kind === "pending") return checksRunning(number, checks.total, url);
  return `${pull(number)} is open, but these checks failed: ${plainList(checks.failed, MAX_FILES_SHOWN)}. ${link(url)}`;
}

export const MERGED_WORDS = `Merged. The shared entry appears once the registry republishes and ${PRODUCT.name} refreshes (/repo-registry, Refresh now).`;

/** Said only when a personal entry waits on the pull request: an edit, a move and a removal keep none. */
export const MERGED_STAND_IN = "Until then, the personal stand-in covers the gap.";

/** What became of the branch after a merge the person asked to clean up. The name is the tool's own, but is sanitized anyway. */
function branchWords(branch: string, outcome: BranchOutcome): string {
  const named = quoted(branch);
  switch (outcome) {
    case "deleted":
      return `The branch ${named} was deleted.`;
    case "gone":
      return `The branch ${named} was already gone.`;
    case "refused":
      return `GitHub wouldn't let ${PRODUCT.name} delete the branch ${named}; delete it on GitHub if you want it gone.`;
    case "failed":
      return `The branch ${named} couldn't be deleted; delete it on GitHub if you want it gone.`;
  }
}

export const mergedAnswer = (number: number, url: string, standIn: boolean, branch?: { name: string; outcome: BranchOutcome }): string =>
  `${pull(number)}: ${MERGED_WORDS}${standIn ? ` ${MERGED_STAND_IN}` : ""}${branch ? ` ${branchWords(branch.name, branch.outcome)}` : ""} ${link(url)}`;

export const closedAnswer = (number: number, url: string): string => `${pull(number)} was closed without merging, and nothing on this machine waits on it. ${link(url)}`;

export const closedTitle = (number: number, entries: string[]): string =>
  `${pull(number)} was closed without merging. What should happen to ${quotedList(entries)}?`;

export function closedResolvedAnswer(choice: string | undefined, o: { number: number; url: string; entries: string[]; problem?: string }): string {
  const entries = quotedList(o.entries);
  const where = link(o.url);
  if (o.problem !== undefined) return `${saveProblemAnswer(o.problem)} ${pull(o.number)} was closed without merging. ${where}`;
  if (choice === KEEP_CLOSED) return `${entries} stays as a personal entry on this machine and no longer waits on ${pull(o.number)}, which was closed. ${where}`;
  if (choice === DROP_CLOSED) return `${entries} was dropped from your personal registry on this machine; ${pull(o.number)} was closed without merging. ${where}`;
  return `Nothing was changed: ${entries} still waits on ${pull(o.number)}, which was closed without merging. Check it again to decide. ${where}`;
}

export const mergeConsent = (number: number): Change => ({
  title: `Check pull request #${number} on GitHub and offer to merge it?`,
  message: "This reads its checks and code owners; nothing merges until you confirm again.",
});

export const mergeNotOpenAnswer = (number: number, merged: boolean, url: string): string =>
  `${pull(number)} ${merged ? "is already merged" : "was closed without merging"}, so there is nothing to merge. ${link(url)}`;

export const mergePendingAnswer = (number: number, url: string): string =>
  `${pull(number)}'s checks are still running, so it can't be merged yet; offer to check again later. ${link(url)}`;

export const mergeFailedChecksAnswer = (number: number, failed: string[], url: string): string =>
  [`${pull(number)} can't be merged: these checks failed:`, dataBlock(failed.map((check) => sanitizeRegistryText(check, MAX_LONG))), link(url)].join("\n");

export const mergeNotOwnerAnswer = (number: number, ownership: Ownership, url: string): string =>
  [`${pull(number)} can't be merged by the person:`, dataBlock([ownershipWords(ownership)]), `A code owner merges it. ${link(url)}`].join("\n");

export function mergeConfirm(number: number, files: string[]): Change {
  return { title: `Merge pull request #${number}?`, message: `${plainList(files, MAX_FILES_SHOWN)}. Checks passed. You own every file.` };
}

export const MERGE_ONLY = "Merge";
export const MERGE_AND_DELETE = "Merge and delete the branch";
export const MERGE_CANCEL = "Cancel";

/**
 * The merge dialog for a pull request whose branch the tool made: the usual confirm's words as one title (a select has no
 * message), and a line saying which branch the second option deletes, after the merge and nowhere else.
 */
export function mergeChoiceTitle(number: number, files: string[], branch: string): string {
  const confirm = mergeConfirm(number, files);
  return [confirm.title, confirm.message, `The branch ${quoted(branch)} is named like the ones ${PRODUCT.name} makes; it can delete it once the merge has gone through.`].join("\n");
}

/** GitHub's refusal or a failed call, as the engine worded it, kept inside a data block with the link. */
export const mergeFailedAnswer = (text: string, url: string): string =>
  ["Nothing was merged.", dataBlock([sanitizeRegistryText(text, MAX_TEXT)]), link(url)].join("\n");

/** A pending pull request as the command lists it: its number first, then the entries waiting on it. */
export const pendingLabel = (number: number, entries: string[]): string => sanitizeRegistryText(`#${number} ${plainList(entries, MAX_LISTED)}`, MAX_LABEL);

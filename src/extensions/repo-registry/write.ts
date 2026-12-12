import { isAbsolute, resolve } from "node:path";
import {
  checkDescription,
  checkDomain,
  checkDomainOf,
  checkRepo,
  checkRepoEdit,
  problemsAnswer,
  slugFor,
  type DomainDraft,
  type RepoDraft,
  type RepoEdit,
  type RepoFields,
} from "../../registry/checks.js";
import { notAvailableAnswer } from "../../registry/answers.js";
import { planFolderBinding, type FolderPlan } from "../../registry/bind.js";
import { draftFromFolder, writtenAsGitHub, type RepoFacts } from "../../registry/draft.js";
import type { GroupEntry, RepoEntry } from "../../registry/model.js";
import { addDomain, addRepo, editDomain, editRepo, moveRepo, removeDomain, removeRepo, type PersonalOp, type PersonalEntries } from "../../registry/personal.js";
import { safeDisplayPath } from "../../registry/text.js";
import type { RegistryIndex } from "../../registry/tree.js";
import {
  changedDomainAnswer,
  changedRepoAnswer,
  DECLINED,
  domainMissingAnswer,
  domainPreview,
  editDomainChange,
  editRepoChange,
  folderAnswer,
  holdsReposAnswer,
  moveRepoChange,
  noDraftAnswer,
  notPersonalAnswer,
  REFUSE_GROUP_EDIT,
  REFUSE_PERSONAL_OVER_SHARED,
  REFUSE_SHARED_DOMAIN_REMOVE,
  removeDomainChange,
  removeRepoChange,
  repoMissingAnswer,
  repoPreview,
  saveProblemAnswer,
  savedDomainAnswer,
  savedRepoAnswer,
  shareBlockedAnswer,
  UNSAFE_PATH,
  unknownDomainAnswer,
  unknownRepoAnswer,
  usageAnswer,
  waitingAnswer,
  WRITE_FAILED,
  WRITE_NO_UI,
  type Change,
  type FolderOutcome,
} from "../../registry/write-answers.js";
import { recordBinding } from "./bind.js";
import { updatePersonal, withWriteLock, type RegistrySession } from "./session.js";
import type { SharedPort, WriteUI } from "./shared-port.js";

export type { SharedPort, SharedRequest, WriteUI } from "./shared-port.js";

export type WriteAction = "add" | "edit" | "move" | "remove" | "add_domain" | "edit_domain" | "share" | "check" | "merge";

export interface WriteRequest {
  action: WriteAction;
  repo?: string;
  domain?: string;
  umbrella?: string;
  description?: string;
  github?: string;
  remote?: string;
  defaultBranch?: string;
  ownerTeam?: string;
  path?: string;
  pr?: number;
}

interface Flow {
  session: RegistrySession;
  index: RegistryIndex;
  ui: WriteUI;
  cwd: string;
  port: SharedPort;
  now: () => Date;
}

const KEEP = "Keep it personal (this machine only)";
const SHARE = "Share it (open a pull request)";
const CANCEL = "Cancel";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const absolute = (path: string, cwd: string): string => (isAbsolute(path) ? path : resolve(cwd, path));
const isPersonal = (entry: RepoEntry | GroupEntry): boolean => entry.personal !== undefined;
const fieldsOf = (repo: RepoEntry): RepoFields => ({
  name: repo.name,
  github: repo.github,
  remote: repo.remote,
  defaultBranch: repo.defaultBranch,
  description: repo.description,
});

/** A group Rad Agent may change: a `kind: "domain"` group under an umbrella, not a deployable. */
const isPlainDomain = (index: RegistryIndex, group: GroupEntry): boolean => group.kind === "domain" && !index.isDeployable(group) && group.parent !== undefined;

/**
 * Runs one registry write, personal or shared, and returns what the agent is told. The dialog is the gate and it is
 * enforced here: without a UI nothing runs, every personal write and every share waits for the person's choice, and
 * nothing in the request can answer it. The whole flow holds the write lock once; port methods run inside it. Never throws.
 */
export async function runWriteFlow(
  session: RegistrySession,
  req: WriteRequest,
  ui: WriteUI,
  o: { hasUI: boolean; cwd: string; port: SharedPort; now?: () => Date },
): Promise<string> {
  if (!o.hasUI) return WRITE_NO_UI;
  try {
    return await withWriteLock(session, async () => {
      const { index } = session;
      if (!index) return notAvailableAnswer(session.unavailable ?? "no copy yet");
      return await dispatch({ session, index, ui, cwd: o.cwd, port: o.port, now: o.now ?? (() => new Date()) }, req);
    });
  } catch {
    return WRITE_FAILED;
  }
}

function dispatch(f: Flow, req: WriteRequest): Promise<string> | string {
  switch (req.action) {
    case "add":
      return addRepoFlow(f, req);
    case "add_domain":
      return addDomainFlow(f, req);
    case "edit":
      return editRepoFlow(f, req);
    case "move":
      return moveRepoFlow(f, req);
    case "remove":
      return removeFlow(f, req);
    case "edit_domain":
      return editDomainFlow(f, req);
    case "share":
      return shareFlow(f, req);
    case "check":
    case "merge":
      return pullFlow(f, req);
  }
}

/** Applies a personal edit and returns `said`, or why nothing was saved. */
function save(f: Flow, op: (fresh: PersonalEntries) => PersonalOp, said: string): string {
  const problem = updatePersonal(f.session, op);
  return problem === undefined ? said : saveProblemAnswer(problem);
}

const confirmed = async (f: Flow, change: Change): Promise<boolean> => (await f.ui.confirm(change.title, change.message)) === true;

// ---- add ----

function factsDraft(facts: RepoFacts): Partial<RepoDraft> {
  return {
    github: facts.github,
    remote: facts.remote,
    ...(facts.defaultBranch !== undefined ? { defaultBranch: facts.defaultBranch } : {}),
    ...(facts.name !== undefined ? { name: facts.name } : {}),
  };
}

async function addRepoFlow(f: Flow, req: WriteRequest): Promise<string> {
  if (req.path !== undefined && safeDisplayPath(req.path) === undefined) return UNSAFE_PATH;
  const drafted = draftFromFolder(req.path !== undefined ? absolute(req.path, f.cwd) : f.cwd, f.index);

  // The folder's facts are used only for the folder's own repo; a different `github` never borrows its remote or branch.
  let base: Partial<RepoDraft>;
  if (drafted.ok && (req.github === undefined || same(req.github, drafted.facts.github))) {
    base = factsDraft(drafted.facts);
  } else if (req.github !== undefined) {
    const name = slugFor(req.github, f.index);
    base = { github: req.github, ...(name !== undefined ? { name } : {}) };
  } else {
    return noDraftAnswer(drafted.ok ? "no GitHub repo was given" : drafted.problem);
  }
  const { github: givenGithub, remote: givenRemote } = writtenAsGitHub(
    { ...(req.github !== undefined ? { github: req.github } : {}), ...(req.remote !== undefined ? { remote: req.remote } : {}) },
    drafted.ok ? { folder: drafted.facts } : {},
  );
  const merged: Partial<RepoDraft> = {
    ...base,
    ...(req.repo !== undefined ? { name: req.repo } : {}),
    ...(givenGithub !== undefined ? { github: givenGithub } : {}),
    ...(givenRemote !== undefined ? { remote: givenRemote } : {}),
    ...(req.defaultBranch !== undefined ? { defaultBranch: req.defaultBranch } : {}),
    ...(req.description !== undefined ? { description: req.description } : {}),
    ...(req.domain !== undefined ? { domain: req.domain } : {}),
  };

  const missing = [
    ...(merged.domain === undefined ? ["domain"] : []),
    ...(merged.description === undefined ? ["description"] : []),
    ...(merged.remote === undefined ? ["remote"] : []),
    ...(merged.defaultBranch === undefined ? ["default_branch"] : []),
    ...(merged.name === undefined ? ["repo (no free name could be made from the GitHub name; pass one)"] : []),
  ];
  const { name, github, remote, defaultBranch, description, domain } = merged;
  if (missing.length > 0 || !name || !github || !remote || !defaultBranch || description === undefined || !domain) {
    return repoMissingAnswer(merged, missing);
  }

  const draft: RepoDraft = { name, github, remote, defaultBranch, description, domain };
  const problems = checkRepo(draft, f.index);
  if (problems.length > 0) return problemsAnswer(problems);

  // The folder the draft came from is where the repo lives here, and the person sees that before the one yes.
  const recording = drafted.ok && same(draft.github, drafted.facts.github) ? planFolderBinding(draft.github, req.path !== undefined ? absolute(req.path, f.cwd) : f.cwd, { name: draft.name, file: f.session.files.local }) : undefined;
  const pending = f.index.group(draft.domain)?.personal?.pending;
  const canShare = pending === undefined;
  const choice = await f.ui.select(repoPreview(draft, pending?.number, recording).join("\n"), [KEEP, ...(canShare ? [SHARE] : []), CANCEL]);
  if (choice === KEEP) {
    const problem = updatePersonal(f.session, (entries) => addRepo(entries, draft));
    if (problem !== undefined) return saveProblemAnswer(problem);
    return withFolder(savedRepoAnswer(draft, canShare), recordFolder(f, draft.name, recording), draft.name);
  }
  if (choice === SHARE && canShare) {
    const answer = await f.port.propose({ kind: "add-repo", draft, consented: true }, f.ui);
    // The stand-in is saved only once the pull request has opened; without it nothing here waits on the repo.
    const kept = f.session.index?.repo(draft.name)?.personal !== undefined;
    return kept ? withFolder(answer, recordFolder(f, draft.name, recording), draft.name) : answer;
  }
  return DECLINED;
}

/** Records the folder the add offered, after the entry is saved. `undefined`: no folder was offered. A failure keeps the entry. */
function recordFolder(f: Flow, repo: string, plan: FolderPlan | undefined): FolderOutcome | undefined {
  if (plan === undefined) return undefined;
  if (plan.kind === "none") return { kind: "not-recorded", why: plan.why };
  return recordBinding(f.session, repo, plan.path, f.now()) === undefined ? { kind: "recorded", path: plan.path } : { kind: "not-recorded", why: "write" };
}

const withFolder = (answer: string, outcome: FolderOutcome | undefined, repo: string): string =>
  outcome === undefined ? answer : `${answer}\n${folderAnswer(outcome, repo)}`;

async function addDomainFlow(f: Flow, req: WriteRequest): Promise<string> {
  const { domain: name, umbrella, description } = req;
  const missing = [
    ...(name === undefined ? ["domain"] : []),
    ...(umbrella === undefined ? ["umbrella"] : []),
    ...(description === undefined ? ["description"] : []),
  ];
  if (missing.length > 0 || name === undefined || umbrella === undefined || description === undefined) {
    return domainMissingAnswer(
      { ...(name !== undefined ? { name } : {}), ...(umbrella !== undefined ? { umbrella } : {}), ...(description !== undefined ? { description } : {}), ...(req.ownerTeam !== undefined ? { ownerTeam: req.ownerTeam } : {}) },
      missing,
    );
  }

  const draft: DomainDraft = { name, umbrella, description, ...(req.ownerTeam !== undefined ? { ownerTeam: req.ownerTeam } : {}) };
  const problems = checkDomain(draft, f.index);
  if (problems.length > 0) return problemsAnswer(problems);

  const choice = await f.ui.select(domainPreview(draft).join("\n"), [KEEP, SHARE, CANCEL]);
  if (choice === KEEP) return save(f, (entries) => addDomain(entries, draft), savedDomainAnswer(draft));
  if (choice === SHARE) return f.port.propose({ kind: "add-domain", draft, consented: true }, f.ui);
  return DECLINED;
}

// ---- edit, move, remove ----

/** The facts of the folder the request is about (`path`, else where the agent stands), when it is a GitHub repo and its path is safe to read. */
function folderFacts(f: Flow, req: WriteRequest): RepoFacts | undefined {
  if (req.path !== undefined && safeDisplayPath(req.path) === undefined) return undefined;
  const drafted = draftFromFolder(req.path !== undefined ? absolute(req.path, f.cwd) : f.cwd, f.index);
  return drafted.ok ? drafted.facts : undefined;
}

async function editRepoFlow(f: Flow, req: WriteRequest): Promise<string> {
  if (req.repo === undefined) return usageAnswer("edit", "repo");
  const entry = f.index.repo(req.repo);
  if (!entry) return unknownRepoAnswer(req.repo);
  const folder = req.github !== undefined || req.remote !== undefined ? folderFacts(f, req) : undefined;
  const { github, remote } = writtenAsGitHub(
    { ...(req.github !== undefined ? { github: req.github } : {}), ...(req.remote !== undefined ? { remote: req.remote } : {}) },
    { ...(folder ? { folder } : {}), entry: { github: entry.github, remote: entry.remote } },
  );
  const edit: RepoEdit = {
    ...(github !== undefined ? { github } : {}),
    ...(remote !== undefined ? { remote } : {}),
    ...(req.defaultBranch !== undefined ? { defaultBranch: req.defaultBranch } : {}),
    ...(req.description !== undefined ? { description: req.description } : {}),
  };
  if (Object.keys(edit).length === 0) return usageAnswer("edit", "repo and at least one of github, remote, default_branch or description");
  if (entry.personal?.pending) return waitingAnswer(entry.name, entry.personal.pending.number);

  const current = fieldsOf(entry);
  const problems = checkRepoEdit(current, edit, f.index);
  if (problems.length > 0) return problemsAnswer(problems);

  if (!isPersonal(entry)) {
    const before: RepoDraft = { ...current, domain: f.index.ownerDomain(entry.name)?.name ?? "" };
    return f.port.propose({ kind: "edit-repo", name: entry.name, fields: edit, before }, f.ui);
  }
  if (!(await confirmed(f, editRepoChange(current, edit)))) return DECLINED;
  return save(f, (entries) => editRepo(entries, entry.name, edit), changedRepoAnswer(entry.name, "edited"));
}

async function moveRepoFlow(f: Flow, req: WriteRequest): Promise<string> {
  if (req.repo === undefined || req.domain === undefined) return usageAnswer("move", "repo and domain");
  const entry = f.index.repo(req.repo);
  if (!entry) return unknownRepoAnswer(req.repo);
  if (entry.personal?.pending) return waitingAnswer(entry.name, entry.personal.pending.number);
  const target = f.index.group(req.domain);
  if (target && !isPersonal(entry) && isPersonal(target)) return REFUSE_PERSONAL_OVER_SHARED;

  const problems = checkDomainOf(req.domain, f.index);
  if (problems.length > 0) return problemsAnswer(problems);
  if (!target) return unknownDomainAnswer(req.domain);
  const from = f.index.ownerDomain(entry.name)?.name ?? "";

  if (!isPersonal(entry)) {
    return f.port.propose({ kind: "move-repo", name: entry.name, to: target.name, repo: fieldsOf(entry) }, f.ui);
  }
  if (!(await confirmed(f, moveRepoChange(entry.name, from, target.name)))) return DECLINED;
  return save(f, (entries) => moveRepo(entries, entry.name, target.name), changedRepoAnswer(entry.name, "moved"));
}

function removeFlow(f: Flow, req: WriteRequest): Promise<string> | string {
  if (req.domain !== undefined && req.repo === undefined) return removeDomainFlow(f, req.domain);
  if (req.repo !== undefined && req.domain === undefined) return removeRepoFlow(f, req.repo);
  return usageAnswer("remove", "either repo or domain, not both");
}

async function removeRepoFlow(f: Flow, name: string): Promise<string> {
  const entry = f.index.repo(name);
  if (!entry) return unknownRepoAnswer(name);
  if (entry.personal?.pending) return waitingAnswer(entry.name, entry.personal.pending.number);
  if (!isPersonal(entry)) {
    return f.port.propose({ kind: "remove-repo", name: entry.name }, f.ui);
  }
  if (!(await confirmed(f, removeRepoChange(entry.name, f.index.ownerDomain(entry.name)?.name ?? "", entry.description)))) return DECLINED;
  return save(f, (entries) => removeRepo(entries, entry.name), changedRepoAnswer(entry.name, "removed"));
}

async function removeDomainFlow(f: Flow, name: string): Promise<string> {
  const group = f.index.group(name);
  if (!group) return unknownDomainAnswer(name);
  if (!isPersonal(group)) return REFUSE_SHARED_DOMAIN_REMOVE;
  if (group.personal?.pending) return waitingAnswer(group.name, group.personal.pending.number);
  if (group.members.length > 0) return holdsReposAnswer(group.name);
  if (!(await confirmed(f, removeDomainChange(group.name, group.description)))) return DECLINED;
  return save(f, (entries) => removeDomain(entries, group.name), changedDomainAnswer(group.name, "removed"));
}

async function editDomainFlow(f: Flow, req: WriteRequest): Promise<string> {
  if (req.domain === undefined || req.description === undefined) return usageAnswer("edit_domain", "domain and description");
  const group = f.index.group(req.domain);
  if (!group) return unknownDomainAnswer(req.domain);
  if (!isPlainDomain(f.index, group)) return REFUSE_GROUP_EDIT;
  if (group.personal?.pending) return waitingAnswer(group.name, group.personal.pending.number);

  const problems = checkDescription(req.description);
  if (problems.length > 0) return problemsAnswer(problems);

  const { description } = req;
  if (!isPersonal(group)) {
    return f.port.propose({ kind: "edit-domain", name: group.name, description }, f.ui);
  }
  if (!(await confirmed(f, editDomainChange(group.name, group.description, description)))) return DECLINED;
  return save(f, (entries) => editDomain(entries, group.name, description), changedDomainAnswer(group.name, "edited"));
}

// ---- share, check, merge ----

function shareFlow(f: Flow, req: WriteRequest): Promise<string> | string {
  if (req.repo === undefined && req.domain === undefined) return usageAnswer("share", "repo or domain");
  const repo = req.repo !== undefined ? f.index.repo(req.repo) : undefined;
  const group = req.domain !== undefined ? f.index.group(req.domain) : undefined;
  if (req.repo !== undefined && !repo) return unknownRepoAnswer(req.repo);
  if (req.domain !== undefined && !group) return unknownDomainAnswer(req.domain);

  for (const entry of [repo, group]) {
    if (!entry) continue;
    if (!isPersonal(entry)) return notPersonalAnswer(entry.name);
    if (entry.personal?.pending) return waitingAnswer(entry.name, entry.personal.pending.number);
  }
  if (repo) {
    const own = f.index.ownerDomain(repo.name);
    if (own?.personal?.pending) return shareBlockedAnswer(repo.name, own.personal.pending.number);
  }
  return f.port.propose({ kind: "share", ...(repo ? { repo: repo.name } : {}), ...(group ? { domain: group.name } : {}) }, f.ui);
}

function pullFlow(f: Flow, req: WriteRequest): Promise<string> | string {
  if (req.pr === undefined) return usageAnswer(req.action, "pr");
  return req.action === "check" ? f.port.check(req.pr, f.ui) : f.port.merge(req.pr, f.ui);
}

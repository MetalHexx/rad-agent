import type { RepoFields } from "../../registry/checks.js";
import type { Change as PlanChange } from "../../registry/change.js";
import type { FetchLike } from "../../registry/github.js";
import {
  addDomain,
  addRepo,
  clearPromotion,
  dropPromotion,
  markPending,
  pendingPulls,
  pullUrl,
  type PersonalDomain,
  type PersonalEntries,
  type PersonalOp,
  type Promotion,
} from "../../registry/personal.js";
import { openChange, prepareChange, type ProposeEnv } from "../../registry/propose.js";
import { checkPull, mergeChange, ownBranch, prepareMerge, type PullsEnv } from "../../registry/pulls.js";
import type { RunCommand } from "../../registry/run.js";
import {
  addDomainLines,
  addRepoLines,
  checkConsent,
  CHECK_DECLINED,
  checkOpenAnswer,
  checkOpenWords,
  closedAnswer,
  closedResolvedAnswer,
  closedTitle,
  DROP_CLOSED,
  editDomainLines,
  editRepoLines,
  KEEP_CLOSED,
  LATER_CLOSED,
  mergeChoiceTitle,
  mergeConfirm,
  mergeConsent,
  MERGE_AND_DELETE,
  MERGE_CANCEL,
  MERGE_DECLINED,
  MERGE_ONLY,
  mergedAnswer,
  mergeFailedAnswer,
  mergeFailedChecksAnswer,
  mergeNotOpenAnswer,
  mergeNotOwnerAnswer,
  mergePendingAnswer,
  moveRepoLines,
  NO_REGISTRY,
  notPersonalAnswer,
  openConfirm,
  openedAnswer,
  openFailureAnswer,
  OPEN_DECLINED,
  prepareFailureAnswer,
  proposeConsent,
  pullFailureAnswer,
  reasonOf,
  REASON_PROMPT,
  removeRepoLines,
  SHARE_DECLINED,
  shareBlockedAnswer,
  unknownDomainAnswer,
  usageAnswer,
  waitingAnswer,
} from "../../registry/write-answers.js";
import { updatePersonal, type RegistrySession } from "./session.js";
import type { SharedPort, SharedRequest, WriteUI } from "./shared-port.js";

export interface SharedPortOptions {
  env: NodeJS.ProcessEnv;
  githubApi: string;
  now: () => Date;
  fetch?: FetchLike;
  run?: RunCommand;
}

type Step = (entries: PersonalEntries) => PersonalOp;

/** A shared change resolved against the personal entries, ready to be confirmed and prepared. */
interface Resolved {
  change: PlanChange;
  /** What the first confirm shows. */
  preview: string[];
  /** The personal entries that stand in for the change until the registry has it. Absent when none is kept. */
  standIn?: { names: string[]; record(promotion: Promotion): Step };
  /** Whether a failed preflight may be answered by keeping the entry personal: only while the entry is not saved yet. */
  canKeepPersonal: boolean;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const fieldsOf = (repo: RepoFields): RepoFields => ({
  name: repo.name,
  github: repo.github,
  remote: repo.remote,
  defaultBranch: repo.defaultBranch,
  description: repo.description,
});

const domainDraftOf = (domain: PersonalDomain) => ({
  name: domain.name,
  umbrella: domain.umbrella,
  description: domain.description,
  ...(domain.ownerTeam !== undefined ? { ownerTeam: domain.ownerTeam } : {}),
});

/** The steps in order on the same entries, stopping at the first that is refused. */
function inOrder(...steps: Step[]): Step {
  return (entries) => {
    let current = entries;
    for (const step of steps) {
      const result = step(current);
      if (!result.ok) return result;
      current = result.entries;
    }
    return { ok: true, entries: current };
  };
}

/** A repo going into `repo.domain`: an `add-repo` into a shared domain, or a new domain file carrying it while the domain is personal. */
function intoDomain(session: RegistrySession, repo: RepoFields & { domain: string }, isNew: boolean): Resolved | string {
  const group = session.index?.group(repo.domain);
  if (!group) return unknownDomainAnswer(repo.domain);
  const draft = { ...fieldsOf(repo), domain: group.name };
  const addIfNew: Step = (entries) => (isNew ? addRepo(entries, draft) : { ok: true, entries });

  if (group.personal === undefined) {
    return {
      change: { kind: "add-repo", repo: draft },
      preview: addRepoLines(draft),
      standIn: { names: [draft.name], record: (promotion) => inOrder(addIfNew, (entries) => markPending(entries, { repos: [draft.name], domains: [] }, promotion)) },
      canKeepPersonal: isNew,
    };
  }
  if (group.personal.pending) return shareBlockedAnswer(draft.name, group.personal.pending.number);
  const domain = session.personal.domains.find((entry) => same(entry.name, group.name));
  if (!domain) return unknownDomainAnswer(group.name);
  const domainDraft = domainDraftOf(domain);
  return {
    change: { kind: "add-domain", domain: domainDraft, repos: [fieldsOf(draft)] },
    preview: addDomainLines(domainDraft, [draft.name]),
    standIn: {
      names: [draft.name, domain.name],
      record: (promotion) => inOrder(addIfNew, (entries) => markPending(entries, { repos: [draft.name], domains: [domain.name] }, promotion)),
    },
    canKeepPersonal: isNew,
  };
}

function resolveShare(session: RegistrySession, req: Extract<SharedRequest, { kind: "share" }>): Resolved | string {
  if (req.repo !== undefined && req.domain !== undefined) return usageAnswer("share", "either repo or domain, not both");
  if (req.repo !== undefined) {
    const repo = session.personal.repos.find((entry) => same(entry.name, req.repo!));
    if (!repo) return notPersonalAnswer(req.repo);
    if (repo.promotion) return waitingAnswer(repo.name, repo.promotion.number);
    return intoDomain(session, repo, false);
  }
  if (req.domain === undefined) return usageAnswer("share", "repo or domain");
  const domain = session.personal.domains.find((entry) => same(entry.name, req.domain!));
  if (!domain) return notPersonalAnswer(req.domain);
  if (domain.promotion) return waitingAnswer(domain.name, domain.promotion.number);
  const repos = session.personal.repos.filter((entry) => same(entry.domain, domain.name) && entry.promotion === undefined);
  const domainDraft = domainDraftOf(domain);
  const names = repos.map((repo) => repo.name);
  return {
    change: { kind: "add-domain", domain: domainDraft, repos: repos.map(fieldsOf) },
    preview: addDomainLines(domainDraft, names),
    standIn: { names: [domain.name, ...names], record: (promotion) => (entries) => markPending(entries, { repos: names, domains: [domain.name] }, promotion) },
    canKeepPersonal: false,
  };
}

function resolve(session: RegistrySession, req: SharedRequest): Resolved | string {
  switch (req.kind) {
    case "add-repo":
      return intoDomain(session, req.draft, true);
    case "add-domain":
      return {
        change: { kind: "add-domain", domain: req.draft, repos: [] },
        preview: addDomainLines(req.draft, []),
        standIn: {
          names: [req.draft.name],
          record: (promotion) => inOrder((entries) => addDomain(entries, req.draft), (entries) => markPending(entries, { repos: [], domains: [req.draft.name] }, promotion)),
        },
        canKeepPersonal: true,
      };
    case "share":
      return resolveShare(session, req);
    case "edit-repo":
      return { change: { kind: "edit-repo", name: req.name, fields: req.fields }, preview: editRepoLines(req.before, req.fields), canKeepPersonal: false };
    case "move-repo":
      return {
        change: { kind: "move-repo", name: req.name, to: req.to, repo: req.repo },
        preview: moveRepoLines(req.name, session.index?.ownerDomain(req.name)?.name ?? "", req.to),
        canKeepPersonal: false,
      };
    case "remove-repo":
      return { change: { kind: "remove-repo", name: req.name }, preview: removeRepoLines(req.name), canKeepPersonal: false };
    case "edit-domain":
      return {
        change: { kind: "edit-domain", name: req.name, description: req.description },
        preview: editDomainLines(req.name, session.index?.group(req.name)?.description ?? "", req.description),
        canKeepPersonal: false,
      };
  }
}

/** `updatePersonal` for a pull request that is already open: a failure is a problem to report, never a lost answer. */
function savePersonal(session: RegistrySession, step: Step): string | undefined {
  try {
    return updatePersonal(session, step);
  } catch {
    return "the personal file could not be updated";
  }
}

/**
 * The write tool's shared side: consent, then the registry's checks, then a second confirm before anything is pushed,
 * and a merge only for an owner with passed checks and its own yes. Every method must be called with the session's
 * write lock held (`runWriteFlow` holds it for a tool call, the command for its one call) and never takes it itself.
 * The registry is `session.settings.registry`; the personal file is written only after a pull request is open.
 */
export function createSharedPort(session: RegistrySession, o: SharedPortOptions): SharedPort {
  const via = { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.run ? { run: o.run } : {}) };
  const pullsEnv = (registry: string): PullsEnv => ({ env: o.env, registry, apiBase: o.githubApi, ...via });
  const proposeEnv = (registry: string): ProposeEnv => ({ env: o.env, files: session.files, registry, apiBase: o.githubApi, now: o.now(), ...via });

  return {
    /**
     * Proposes one change to the shared registry. Must be called with the write lock held. No request is made before
     * the first yes (the add selects already were one) and nothing is pushed before the second; a no, or a throw,
     * frees the clone's lock.
     */
    async propose(req: SharedRequest, ui: WriteUI): Promise<string> {
      const registry = session.settings.registry;
      if (registry === undefined) return NO_REGISTRY;
      const resolved = resolve(session, req);
      if (typeof resolved === "string") return resolved;

      if (!("consented" in req)) {
        const consent = proposeConsent(resolved.preview);
        if ((await ui.confirm(consent.title, consent.message)) !== true) return SHARE_DECLINED;
      }

      const env = proposeEnv(registry);
      const prepared = await prepareChange(resolved.change, env);
      if (!prepared.ok) return prepareFailureAnswer(prepared, resolved.canKeepPersonal);

      const { prepared: ready } = prepared;
      let handedOver = false;
      let opened: Awaited<ReturnType<typeof openChange>>;
      try {
        // The person's own words for the pull request. Asked after the checks, so it is about a change that passed them.
        const reason = reasonOf(await ui.input(REASON_PROMPT));
        const confirm = openConfirm(ready, reason);
        if ((await ui.confirm(confirm.title, confirm.message)) !== true) return OPEN_DECLINED;
        handedOver = true;
        opened = await openChange(ready, env, reason);
      } finally {
        if (!handedOver) ready.release();
      }
      if (!opened.ok) return openFailureAnswer(opened);

      const { standIn } = resolved;
      const problem = standIn
        ? savePersonal(session, standIn.record({ state: "pending", number: opened.number, url: pullUrl(registry, opened.number), openedAt: o.now().toISOString() }))
        : undefined;
      return openedAnswer({
        number: opened.number,
        url: opened.url,
        ownsAll: ready.ownership.ownsAll,
        ...(standIn ? { standIn: { names: standIn.names, ...(problem !== undefined ? { problem } : {}) } } : {}),
      });
    },

    /**
     * Reads a pull request's state and checks, and settles a closed one's personal entries. Must be called with the
     * write lock held. `confirmed` skips the first yes and is set only by /repo-registry, where choosing the action is it;
     * `forPerson` words an open pull request's result for that person instead of the agent.
     */
    async check(pr: number, ui: WriteUI, opts?: { confirmed?: boolean; forPerson?: boolean }): Promise<string> {
      const registry = session.settings.registry;
      if (registry === undefined) return NO_REGISTRY;
      if (opts?.confirmed !== true) {
        const consent = checkConsent(pr);
        if ((await ui.confirm(consent.title, consent.message)) !== true) return CHECK_DECLINED;
      }

      const result = await checkPull(pr, pullsEnv(registry));
      if (!result.ok) return pullFailureAnswer(result.text, pullUrl(registry, pr));
      const waiting = pendingPulls(session.personal, registry).here.find((entry) => entry.number === pr);
      if (result.pull.merged) return mergedAnswer(pr, result.url, waiting !== undefined);
      if (result.pull.state === "open") return (opts?.forPerson === true ? checkOpenWords : checkOpenAnswer)(pr, result.url, result.checks);

      if (!waiting) return closedAnswer(pr, result.url);
      const choice = await ui.select(closedTitle(pr, waiting.names), [KEEP_CLOSED, DROP_CLOSED, LATER_CLOSED]);
      let problem: string | undefined;
      if (choice === KEEP_CLOSED) {
        problem = savePersonal(session, (entries) => ({ ok: true, entries: clearPromotion(entries, registry, pr) }));
      } else if (choice === DROP_CLOSED) {
        problem = savePersonal(session, (entries) => ({ ok: true, entries: dropPromotion(entries, registry, pr) }));
      }
      return closedResolvedAnswer(choice, { number: pr, url: result.url, entries: waiting.names, ...(problem !== undefined ? { problem } : {}) });
    },

    /**
     * Offers to merge a pull request the person owns every file of and whose checks passed. Must be called with the
     * write lock held. It asks before any request and again before the merge itself, every time.
     */
    async merge(pr: number, ui: WriteUI): Promise<string> {
      const registry = session.settings.registry;
      if (registry === undefined) return NO_REGISTRY;
      const consent = mergeConsent(pr);
      if ((await ui.confirm(consent.title, consent.message)) !== true) return MERGE_DECLINED;

      const env = pullsEnv(registry);
      const prepared = await prepareMerge(pr, env);
      if (!prepared.ok) return pullFailureAnswer(prepared.text, pullUrl(registry, pr));
      const { pull, checks, ownership, url } = prepared;
      if (pull.state !== "open" || pull.merged) return mergeNotOpenAnswer(pr, pull.merged, url);
      if (checks.kind === "pending") return mergePendingAnswer(pr, url);
      if (checks.kind === "failed") return mergeFailedChecksAnswer(pr, checks.failed, url);
      if (!ownership.ownsAll) return mergeNotOwnerAnswer(pr, ownership, url);

      const files = ownership.files.map((file) => file.path);
      // A branch Rad Agent made for this pull request is offered for deletion in the same yes; any other is left alone.
      const branch = ownBranch(pull);
      let deleting: string | undefined;
      if (branch !== undefined) {
        const choice = await ui.select(mergeChoiceTitle(pr, files, branch), [MERGE_ONLY, MERGE_AND_DELETE, MERGE_CANCEL]);
        if (choice !== MERGE_ONLY && choice !== MERGE_AND_DELETE) return MERGE_DECLINED;
        if (choice === MERGE_AND_DELETE) deleting = branch;
      } else {
        const confirm = mergeConfirm(pr, files);
        if ((await ui.confirm(confirm.title, confirm.message)) !== true) return MERGE_DECLINED;
      }
      const merged = await mergeChange(pr, prepared.method, pull.headSha, env, deleting);
      if (!merged.ok) return mergeFailedAnswer(merged.text, url);
      const standIn = pendingPulls(session.personal, registry).here.some((entry) => entry.number === pr);
      return mergedAnswer(pr, merged.url, standIn, deleting !== undefined && merged.branch !== undefined ? { name: deleting, outcome: merged.branch } : undefined);
    },
  };
}

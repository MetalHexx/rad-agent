import { existsSync, mkdirSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Product } from "../../product.js";
import { statsSentence } from "../../registry/awareness.js";
import { readBindings } from "../../registry/bindings.js";
import { borrowGitHubToken } from "../../registry/credentials.js";
import type { FetchLike } from "../../registry/github.js";
import { pendingPulls } from "../../registry/personal.js";
import { connectFailedNotice, refreshNotice, refreshProblemWords, type Notice } from "../../registry/notices.js";
import { refreshRegistry, type RefreshOutcome } from "../../registry/refresh.js";
import type { RunCommand } from "../../registry/run.js";
import { REPO_REGISTRY, registryFromAddress, repoRegistrySettingsSpec } from "../../registry/settings.js";
import { readSyncState } from "../../registry/store.js";
import { sanitizeRegistryText } from "../../registry/text.js";
import { pendingLabel } from "../../registry/write-answers.js";
import { ensureSchemaCopy, settingsSchema, updateSettingsFile } from "../../settings/index.js";
import { runBindFlow } from "./bind.js";
import { applyRefresh, copyDateOf, nearDomains, withWriteLock, type RegistrySession } from "./session.js";
import type { SharedPort } from "./shared-port.js";

export interface RepoRegistryCommandOptions {
  product: Product;
  session: RegistrySession;
  env: NodeJS.ProcessEnv;
  githubApi: string;
  now: () => Date;
  fetch?: FetchLike;
  run?: RunCommand;
}

const WIDTH = 76;
const ASK = "Repo registry on GitHub (owner/name, or its address)";
const ACTIONS = ["Refresh now", "Change registry", "Set up repos", "Bind a repo"] as const;
const CHECK_PENDING = "Check pending pull requests";
const BACK = "Back";
const CLOSE = "Close";
const SETUP_LATER =
  "Guided repo setup is not built yet. For now, tell the agent the folder where a repo lives and it will offer to bind it, or ask it to clone the repo.";
const registrySetting = repoRegistrySettingsSpec["registry"]!;

/** `/repo-registry`: sets up a registry when none is connected, otherwise shows its status and what can be done. */
export function registerRepoRegistryCommand(pi: ExtensionAPI, o: RepoRegistryCommandOptions): void {
  pi.registerCommand(REPO_REGISTRY, {
    description: `Connect ${o.product.name} to a repo registry on GitHub, or see its status`,
    handler: async (_args, ctx) => {
      try {
        if (!ctx.hasUI) return;
        const { session } = o;
        const bindings = readBindings(session.files.local);
        if (bindings.ok) session.bindings = bindings.file;
        if (session.settings.registry === undefined) await connect(o, ctx, undefined);
        else await status(o, ctx, session.settings.registry);
      } catch {}
    },
  });
}

/** Never throws: a stale context throws once `/reload` has replaced the session. */
function say(ctx: ExtensionCommandContext, notice: Notice): void {
  try {
    ctx.ui.notify(notice.text, notice.level);
  } catch {}
}

async function status(o: RepoRegistryCommandOptions, ctx: ExtensionCommandContext, registry: string): Promise<void> {
  const port = o.session.sharedPort;
  const canCheck = port !== undefined && pendingPulls(o.session.personal, registry).here.length > 0;
  const choice = await ctx.ui.select(statusTitle(o.session, registry), [...ACTIONS, ...(canCheck ? [CHECK_PENDING] : []), CLOSE]);
  if (choice === "Refresh now") await refreshNow(o, ctx);
  else if (choice === "Change registry") await connect(o, ctx, registry);
  else if (choice === "Set up repos") say(ctx, { level: "info", text: SETUP_LATER });
  else if (choice === "Bind a repo") await bindARepo(o, ctx);
  else if (choice === CHECK_PENDING && port !== undefined) await checkPending(o, ctx, registry, port);
}

function statusTitle(session: RegistrySession, registry: string): string {
  const { index } = session;
  const lines = [`Repo registry: ${registry}`];
  if (index) {
    lines.push(statsSentence(index));
    lines.push(`Copy from ${copyDateOf(index)} (source ${index.registry.meta.sourceSha.slice(0, 7)})`);
  } else {
    const why = session.unavailable;
    lines.push(why === undefined || why === "no copy yet" ? "No copy yet" : `No copy yet: ${why}`);
  }
  const personal = session.personal.repos.length + session.personal.domains.length;
  if (personal > 0) {
    const pulls = pendingPulls(session.personal, registry);
    const waiting = pulls.here.reduce((sum, pull) => sum + pull.names.length, 0);
    lines.push(`${personal} personal ${personal === 1 ? "entry" : "entries"} (${waiting} waiting on pull requests)`);
    if (pulls.elsewhere > 0) lines.push(`${pulls.elsewhere} waiting on pull requests in another registry`);
  }
  if (session.clashes.length > 0) lines.push(`${session.clashes.length} personal ${session.clashes.length === 1 ? "entry" : "entries"} hidden by shared ones`);
  const last = session.lastRefresh ?? readSyncState(session.files).lastRefresh;
  lines.push(`Last refresh: ${last === undefined ? "not run yet" : last.ok ? `worked at ${clock(last.at)}` : `failed: ${last.problem ? refreshProblemWords(last.problem) : "unknown problem"}`}`);
  const bound = Object.keys(session.bindings.bindings).length;
  // The bindings file is only written by the first bind, so a missing one means setup never happened.
  if (!existsSync(session.files.local)) lines.push("Repo setup not done: no repos bound on this machine");
  else lines.push(`${bound} ${bound === 1 ? "repo" : "repos"} bound on this machine`);
  return lines.map((line) => sanitizeRegistryText(line, WIDTH)).join("\n");
}

function clock(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "an unknown time";
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

async function fetchCopy(o: RepoRegistryCommandOptions, repo: string, recordOutcome: boolean): Promise<RefreshOutcome> {
  const token = await borrowGitHubToken(o.env, o.run);
  mkdirSync(o.session.files.dir, { recursive: true });
  return refreshRegistry({
    files: o.session.files,
    source: { apiBase: o.githubApi, repo, ...(token ? { token } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) },
    now: o.now(),
    recordOutcome,
  });
}

function noticeFor(o: RepoRegistryCommandOptions, outcome: RefreshOutcome): Notice | undefined {
  const { session } = o;
  const mode = session.settings.syncSuccessNotice === "off" ? "updated" : session.settings.syncSuccessNotice;
  return refreshNotice(outcome, {
    mode,
    nearDomains: nearDomains(session),
    productName: o.product.name,
    ...(session.freshness ? { copyDate: session.freshness.copyDate } : {}),
  });
}

async function refreshNow(o: RepoRegistryCommandOptions, ctx: ExtensionCommandContext): Promise<void> {
  const outcome = await fetchCopy(o, o.session.settings.registry!, true);
  applyRefresh(o.session, outcome, o.now());
  if (outcome.kind === "unchanged") say(ctx, { level: "info", text: "Repo registry is up to date." });
  else say(ctx, noticeFor(o, outcome) ?? { level: "info", text: "Repo registry updated" });
}

/**
 * Asks for the registry as `owner/name` or a GitHub address, and re-asks once on a bad answer. Only `owner/name` is
 * kept. `undefined`: cancelled or still invalid, already reported.
 */
async function askRegistry(ctx: ExtensionCommandContext, placeholder: string): Promise<string | undefined> {
  for (const title of [ASK, `That isn't owner/name or a GitHub address. ${ASK}`]) {
    const answer = await ctx.ui.input(title, placeholder);
    if (answer === undefined) return undefined;
    const value = registryFromAddress(answer.trim());
    if (registrySetting.accepts(value)) return value;
  }
  say(ctx, { level: "error", text: "That isn't a GitHub repo written owner/name or as a GitHub address; nothing was changed." });
  return undefined;
}

/**
 * Setup (`current` undefined) and change share one path. The new copy is fetched and validated before `settings.json`
 * is touched, and a failed change records nothing, so the connected registry's sync state is as it was.
 */
async function connect(o: RepoRegistryCommandOptions, ctx: ExtensionCommandContext, current: string | undefined): Promise<void> {
  const registry = await askRegistry(ctx, current ?? "owner/name");
  if (registry === undefined) return;

  const outcome = await fetchCopy(o, registry, false);
  if (outcome.kind === "failed") {
    say(ctx, connectFailedNotice(registry, outcome.problem, current === undefined ? {} : { current }));
    return;
  }

  const { session } = o;
  const dir = session.files.dir;
  if (updateSettingsFile(dir, { registry }) !== undefined) {
    say(ctx, { level: "error", text: "Repo registry settings.json could not be written; the registry was not connected." });
    return;
  }
  const schemaProblem = ensureSchemaCopy(dir, settingsSchema(`${o.product.name} repo registry settings`, repoRegistrySettingsSpec));

  // The name first: the merge settles only promotions opened on the connected registry, and that is now the new one.
  session.settings.registry = registry;
  applyRefresh(session, outcome, o.now(), true);
  const stats = session.index ? statsSentence(session.index) : "no copy yet";
  say(ctx, { level: "info", text: `Connected to ${registry}: ${stats}. Run /reload to give the agent the registry.` });
  if (schemaProblem !== undefined) say(ctx, { level: "error", text: `Repo registry ${schemaProblem}` });
}

/** Choosing a pull request here is the consent to contact GitHub, so the port's own first confirm is skipped. */
async function checkPending(o: RepoRegistryCommandOptions, ctx: ExtensionCommandContext, registry: string, port: SharedPort): Promise<void> {
  const pulls = pendingPulls(o.session.personal, registry).here;
  const labels = pulls.map((pull) => pendingLabel(pull.number, pull.names));
  const choice = await ctx.ui.select("Check which pull request?", [...labels, BACK]);
  const picked = choice === undefined ? undefined : pulls[labels.indexOf(choice)];
  if (!picked) return;
  const answer = await withWriteLock(o.session, () => port.check(picked.number, ctx.ui, { confirmed: true, forPerson: true }));
  say(ctx, { level: "info", text: answer });
}

async function bindARepo(o: RepoRegistryCommandOptions, ctx: ExtensionCommandContext): Promise<void> {
  const repo = (await ctx.ui.input("Repo name"))?.trim();
  if (!repo) return;
  const shown = sanitizeRegistryText(repo, 80);
  const how = await ctx.ui.select(`Bind ${shown}`, ["An existing folder", "Clone it", "Cancel"]);
  let request;
  if (how === "An existing folder") {
    const path = (await ctx.ui.input("Folder", ctx.cwd))?.trim();
    if (!path) return;
    request = { repo, path };
  } else if (how === "Clone it") {
    request = { repo, clone: true };
  } else {
    return;
  }
  const result = await runBindFlow(o.session, request, ctx.ui, { env: o.env, cwd: ctx.cwd, now: o.now(), ...(o.run ? { run: o.run } : {}) });
  say(ctx, { level: result.ok ? "info" : "error", text: result.text });
}

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { FetchLike } from "../../github/client.js";
import { openInBrowser } from "../../github/browser.js";
import type { RunCommand } from "../../github/run.js";
import { isLogin } from "../../github/address.js";
import { fetchReach, fetchUser } from "../../github/repos.js";
import { sanitizeText } from "../../github/text.js";
import type { Product } from "../../product.js";
import { connectTeam, type ConnectEnv, type Dialogs } from "../../team/connect.js";
import { TEAM, loadTeamSettings, writeSeen } from "../../team/settings.js";
import { fetchTeam, withGitHub, type SharedEnv, type TeamNow } from "../../team/shared.js";
import { proposeChange, mergeProposed } from "../../team/change.js";
import { PRODUCT_OWNER, editTeamFile, productOwners, type Member, type TeamEdit, type TeamFile } from "../../team/team-file.js";
import * as words from "../../team/words.js";

export interface TeamCommandOptions {
  product: Product;
  /** The extension's folder, `builtinDir(stateDir, "team")`. */
  dir: string;
  env: NodeJS.ProcessEnv;
  githubApi: string;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  fetch?: FetchLike;
  run?: RunCommand;
}

type Level = "info" | "warning" | "error";
type Ctx = ExtensionCommandContext;
type Looked = { ok: true; value: TeamNow } | { ok: false; text: string };
/** `again`: look at the team afresh and show it. `done`: the command is over. */
type Next = "again" | "done";
interface Planned {
  edit: TeamEdit;
  before: string;
  after: string;
  /** The change gives someone the product owner role. */
  newOwner?: string;
}

const TEAM_PATH = "team/team.yml";

/** `/team`: connects a repo when none is, otherwise shows the team and lets a person change it. */
export function registerTeamCommand(pi: ExtensionAPI, o: TeamCommandOptions): void {
  pi.registerCommand(TEAM, {
    description: `Connect ${o.product.name} to your team's GitHub repo, or see and change who is on the team`,
    handler: async (_args, ctx) => {
      try {
        if (!ctx.hasUI) return;
        const { repo, problems } = loadTeamSettings(o.dir);
        for (const problem of problems) say(ctx, problem, "error");
        if (repo === undefined) await connect(o, ctx);
        else await manage(o, ctx, repo);
      } catch {}
    },
  });
}

/** Never throws: a stale context throws once `/reload` or `/new` has replaced the session. */
function say(ctx: Ctx, text: string, level: Level = "info"): void {
  try {
    ctx.ui.notify(text, level);
  } catch {}
}

const dialogs = (ctx: Ctx): Dialogs => ({
  select: (title, options) => ctx.ui.select(title, options),
  input: (title, placeholder) => ctx.ui.input(title, placeholder),
  confirm: (title, message) => ctx.ui.confirm(title, message),
  notify: (message, type) => say(ctx, message, type ?? "info"),
});

const shared = (o: TeamCommandOptions, repo: string): SharedEnv => ({
  env: o.env,
  repo,
  apiBase: o.githubApi,
  now: o.now,
  sleep: o.sleep,
  ...(o.fetch ? { fetch: o.fetch } : {}),
  ...(o.run ? { run: o.run } : {}),
});

const connectEnv = (o: TeamCommandOptions): ConnectEnv => ({
  env: o.env,
  apiBase: o.githubApi,
  now: o.now,
  sleep: o.sleep,
  dir: o.dir,
  productName: o.product.name,
  ...(o.fetch ? { fetch: o.fetch } : {}),
  ...(o.run ? { run: o.run } : {}),
});

async function connect(o: TeamCommandOptions, ctx: Ctx, here?: string): Promise<void> {
  let ui = dialogs(ctx);
  if (here !== undefined) {
    // Setting up a repo already chosen: the first two questions of the connect flow are answered for the person.
    ui = {
      ...ui,
      select: async (title, options) => (title === words.CONNECT_TITLE ? words.OPTION_HAVE : ctx.ui.select(title, options)),
      input: async (title, placeholder) => (title === words.ADDRESS_TITLE ? here : ctx.ui.input(title, placeholder)),
    };
  }
  const outcome = await connectTeam(ui, connectEnv(o));
  if (outcome.kind === "failed") say(ctx, outcome.text, "error");
}

/** Looks at the shared repo and remembers what it said. */
async function look(o: TeamCommandOptions, repo: string): Promise<Looked> {
  const looked = await withGitHub(shared(o, repo), "look at the team", fetchTeam);
  if (!looked.ok) return looked;
  const now = looked.value;
  writeSeen(o.dir, { repo: now.repo, login: now.login, productOwner: now.productOwner, mainBranch: now.mainBranch });
  return { ok: true, value: now };
}

async function manage(o: TeamCommandOptions, ctx: Ctx, repo: string): Promise<void> {
  for (;;) {
    const looked = await look(o, repo);
    if (!looked.ok) {
      const choice = await ctx.ui.select(looked.text, [words.OPTION_OTHER_REPO, words.OPTION_CLOSE]);
      if (choice === words.OPTION_OTHER_REPO) await connect(o, ctx);
      return;
    }
    const now = looked.value;
    if ((await show(o, ctx, now)) === "done") return;
  }
}

async function show(o: TeamCommandOptions, ctx: Ctx, now: TeamNow): Promise<Next> {
  const { file } = now;
  const url = words.teamFileUrl(now.repo, now.mainBranch);
  if (file.kind === "none") {
    const choice = await ctx.ui.select(words.noTeamFileTitle(now.repo), [words.OPTION_SET_UP, words.OPTION_OTHER_REPO, words.OPTION_CLOSE]);
    if (choice === words.OPTION_SET_UP) await connect(o, ctx, now.repo);
    else if (choice === words.OPTION_OTHER_REPO) await connect(o, ctx);
    return "done";
  }
  const title = file.kind === "unreadable" ? words.unreadableTitle(now.repo, file.line, url) : words.teamTitle(now.repo, file.team);
  const team = file.kind === "ok" ? file.team : undefined;
  const canEdit = team !== undefined && !team.newer;
  const listed = team?.members.some((member) => sameLogin(member.github, now.login)) ?? false;
  const choice = await ctx.ui.select(title, [
    ...(canEdit && !listed ? [words.OPTION_ADD_ME] : []),
    ...(canEdit ? [words.OPTION_ADD, words.OPTION_ROLES, words.OPTION_REMOVE] : []),
    words.OPTION_OPEN,
    words.OPTION_OTHER_REPO,
    words.OPTION_CLOSE,
  ]);

  if (choice === words.OPTION_OPEN) {
    if (!(await openInBrowser(url, o.run))) say(ctx, words.couldntOpenBrowser(url));
    return "done";
  }
  if (choice === words.OPTION_OTHER_REPO) {
    await connect(o, ctx);
    return "done";
  }
  if (!team || !canEdit || choice === undefined) return "done";

  let planned: Planned | undefined;
  if (choice === words.OPTION_ADD_ME) planned = planAddMe(now);
  else if (choice === words.OPTION_ADD) planned = await planAdd(o, ctx, now, team);
  else if (choice === words.OPTION_ROLES) planned = await planRoles(o, ctx, now, team);
  else if (choice === words.OPTION_REMOVE) planned = await planRemove(ctx, team);
  if (!planned) return "done";
  return applyChange(o, ctx, now, planned);
}

const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function planAddMe(now: TeamNow): Planned {
  const member: Member = { name: now.login, github: now.login, roles: [] };
  return { edit: { kind: "add", member }, before: words.NOT_ON_TEAM, after: words.personLine(member) };
}

async function planAdd(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, team: TeamFile): Promise<Planned | undefined> {
  const typed = (await ctx.ui.input(words.ASK_LOGIN, "octocat"))?.trim().replace(/^@/, "");
  if (typed === undefined || typed === "") return undefined;
  const account = isLogin(typed) ? await withGitHub(shared(o, now.repo), "look up that account", (src) => fetchUser(src, typed)) : { ok: true as const, value: undefined };
  if (!account.ok) {
    say(ctx, account.text, "error");
    return undefined;
  }
  const login = account.value;
  if (login === undefined) {
    say(ctx, words.noAccount(typed), "warning");
    return undefined;
  }
  if (team.members.some((member) => sameLogin(member.github, login))) {
    say(ctx, words.alreadyOnTeam(login), "warning");
    return undefined;
  }
  const named = await ctx.ui.input(words.ASK_NAME, login);
  if (named === undefined) return undefined;
  const role = await ctx.ui.select(words.ASK_ROLE, [words.OPTION_MEMBER, words.OPTION_OWNER]);
  if (role === undefined) return undefined;
  const owner = role === words.OPTION_OWNER;
  if (owner && !(await mayOwn(o, ctx, now, login))) return undefined;
  const member: Member = { name: sanitizeText(named.trim(), 100) || login, github: login, roles: owner ? [PRODUCT_OWNER] : [] };
  return { edit: { kind: "add", member }, before: words.NOT_ON_TEAM, after: words.personLine(member), ...(owner ? { newOwner: login } : {}) };
}

async function pickMember(ctx: Ctx, team: TeamFile, title: string): Promise<Member | undefined> {
  const labels = team.members.map(words.personLine);
  const choice = await ctx.ui.select(title, labels);
  return choice === undefined ? undefined : team.members[labels.indexOf(choice)];
}

async function planRoles(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, team: TeamFile): Promise<Planned | undefined> {
  const member = await pickMember(ctx, team, words.PICK_ROLES);
  if (!member) return undefined;
  const typed = await ctx.ui.input(words.askRoles(member.name, member.roles), member.roles.join(", "));
  if (typed === undefined) return undefined;
  const roles = words.normalizeRoles(typed);
  if (!roles) {
    say(ctx, words.BAD_ROLE, "warning");
    return undefined;
  }
  if (roles.length === member.roles.length && roles.every((role) => member.roles.includes(role))) {
    say(ctx, words.NO_ROLE_CHANGE);
    return undefined;
  }
  const becomesOwner = roles.includes(PRODUCT_OWNER) && !member.roles.includes(PRODUCT_OWNER);
  if (becomesOwner && !(await mayOwn(o, ctx, now, member.github))) return undefined;
  return {
    edit: { kind: "roles", github: member.github, roles },
    before: words.personLine(member),
    after: words.personLine({ ...member, roles }),
    ...(becomesOwner ? { newOwner: member.github } : {}),
  };
}

async function planRemove(ctx: Ctx, team: TeamFile): Promise<Planned | undefined> {
  const member = await pickMember(ctx, team, words.PICK_REMOVE);
  if (!member) return undefined;
  return { edit: { kind: "remove", github: member.github }, before: words.personLine(member), after: words.REMOVED };
}

/** A product owner must have an account and write reach to the shared repo; says why not when they don't. */
async function mayOwn(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, login: string): Promise<boolean> {
  const checked = await withGitHub(shared(o, now.repo), "check their access", async (src) => {
    const found = await fetchUser(src, login);
    return found === undefined ? ("no-account" as const) : (await fetchReach(src, found)) === "write" ? ("ok" as const) : ("no-write" as const);
  });
  if (!checked.ok) say(ctx, checked.text, "error");
  else if (checked.value === "no-account") say(ctx, words.noAccount(login), "warning");
  else if (checked.value === "no-write") say(ctx, words.noOwnerReach(login, now.repo), "warning");
  return checked.ok && checked.value === "ok";
}

type Proposed =
  | { kind: "stale" }
  | { kind: "refused"; why: Parameters<typeof words.editRefused>[0] }
  | { kind: "failed"; text: string }
  | { kind: "opened"; number: number; url: string; head: string; branch: string; owner: boolean; owners: string[] };

/** After a yes, reads the file again, and only if it is the blob that was shown does it open the pull request. */
async function applyChange(o: TeamCommandOptions, ctx: Ctx, shown: TeamNow, planned: Planned): Promise<Next> {
  if (shown.file.kind !== "ok") return "done";
  if (!(await ctx.ui.confirm(words.CHANGE_TITLE, words.changeMessage(shown.repo, planned.before, planned.after)))) return "done";

  const seen = shown.file.sha;
  const result = await withGitHub<Proposed>(shared(o, shown.repo), "open the change", async (src) => {
    const fresh = await fetchTeam(src);
    if (fresh.file.kind !== "ok" || fresh.file.sha !== seen) return { kind: "stale" };
    const edited = editTeamFile(fresh.file.text, planned.edit);
    if (!edited.ok) return { kind: "refused", why: edited.why };
    const opened = await proposeChange(src, fresh, { path: TEAM_PATH, text: edited.text, sha: seen, title: "Change the team", what: `${planned.before} -> ${planned.after}` }, o.now());
    if (!opened.ok) return { kind: "failed", text: opened.text };
    const owners = productOwners(fresh.file.team).map((member) => member.github);
    return { ...opened, kind: "opened", owner: fresh.productOwner, owners };
  });
  if (!result.ok) {
    say(ctx, result.text, "error");
    return "done";
  }
  const done = result.value;
  if (done.kind === "stale") {
    say(ctx, words.CHANGED_SINCE, "warning");
    return "again";
  }
  if (done.kind === "refused") {
    say(ctx, words.editRefused(done.why), "warning");
    return "done";
  }
  if (done.kind === "failed") {
    say(ctx, done.text, "error");
    return "done";
  }

  if (!done.owner) {
    say(ctx, words.needsOwner(done.owners, done.url));
    return "done";
  }
  const choice = await ctx.ui.select(words.openedTitle(done.url), [words.OPTION_MERGE_NOW, words.OPTION_LEAVE_OPEN]);
  if (choice !== words.OPTION_MERGE_NOW) {
    say(ctx, words.leftOpen(done.url));
    return "done";
  }
  const merged = await withGitHub(shared(o, shown.repo), "merge the change", (src) => mergeProposed(src, done, o.sleep));
  if (!merged.ok) say(ctx, words.mergeNotDone(merged.text, done.url), "error");
  else if (!merged.value.ok) say(ctx, words.mergeNotDone(merged.value.text, done.url), "warning");
  else say(ctx, words.MERGED);
  return "done";
}

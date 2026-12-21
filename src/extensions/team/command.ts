import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { FetchLike } from "../../github/client.js";
import { openInBrowser } from "../../github/browser.js";
import type { RunCommand } from "../../github/run.js";
import { isLogin, sameLogin } from "../../github/address.js";
import { fetchReach, fetchUser } from "../../github/repos.js";
import { sanitizeText } from "../../github/text.js";
import type { Product } from "../../product.js";
import { proposeChange, type OpenedChange } from "../../team/change.js";
import * as changeWords from "../../team/change-words.js";
import { connectRepo, connectTeam, type ConnectEnv } from "../../team/connect.js";
import { TEAM, loadTeamSettings, writeSeen } from "../../team/settings.js";
import { fetchTeam, withGitHub, type SharedEnv, type TeamNow } from "../../team/shared.js";
import { PRODUCT_OWNER, editTeamFile, type Member, type TeamEdit, type TeamFile } from "../../team/team-file.js";
import * as words from "../../team/words.js";
import { dialogsOf, say } from "../dialogs.js";
import { settleChange } from "../settle-change.js";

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

type Ctx = ExtensionCommandContext;
type Looked = { ok: true; value: TeamNow } | { ok: false; text: string };
/** `again`: look at the team afresh and show it. `done`: the command is over. */
type Next = "again" | "done";
type PersonChange = changeWords.PersonChange;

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

/** Asks which repo, unless it is `here`, the one already chosen. */
async function connect(o: TeamCommandOptions, ctx: Ctx, here?: string): Promise<void> {
  const outcome = here === undefined ? await connectTeam(dialogsOf(ctx), connectEnv(o)) : await connectRepo(dialogsOf(ctx), connectEnv(o), here);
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

  let planned: PersonChange | undefined;
  if (choice === words.OPTION_ADD_ME) planned = { name: now.login, github: now.login, after: [] };
  else if (choice === words.OPTION_ADD) planned = await planAdd(o, ctx, now, team);
  else if (choice === words.OPTION_ROLES) planned = await planRoles(o, ctx, now, team);
  else if (choice === words.OPTION_REMOVE) planned = await planRemove(ctx, team);
  if (!planned) return "done";
  return applyChange(o, ctx, now, planned);
}

async function planAdd(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, team: TeamFile): Promise<PersonChange | undefined> {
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
  const roles = await askRole(o, ctx, now, login);
  return roles && { name: sanitizeText(named.trim(), 100) || login, github: login, after: roles };
}

/** The roles of someone who is being added. Asked again when they can't be a product owner yet, so they can still be a team member. */
async function askRole(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, login: string): Promise<string[] | undefined> {
  for (;;) {
    const role = await ctx.ui.select(words.ASK_ROLE, [words.OPTION_MEMBER, words.OPTION_OWNER]);
    if (role === undefined) return undefined;
    if (role === words.OPTION_MEMBER) return [];
    const may = await mayOwn(o, ctx, now, login);
    if (may === "yes") return [PRODUCT_OWNER];
    if (may === "unknown") return undefined;
    say(ctx, words.cantJoinAsOwner(login, now.repo), "warning");
  }
}

async function pickMember(ctx: Ctx, team: TeamFile, title: string): Promise<Member | undefined> {
  const labels = team.members.map(words.personLine);
  const choice = await ctx.ui.select(title, labels);
  return choice === undefined ? undefined : team.members[labels.indexOf(choice)];
}

async function planRoles(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, team: TeamFile): Promise<PersonChange | undefined> {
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
  const may = becomesOwner ? await mayOwn(o, ctx, now, member.github) : "yes";
  if (may === "no-write") say(ctx, words.noOwnerReach(member.github, now.repo), "warning");
  return may === "yes" ? { name: member.name, github: member.github, before: member.roles, after: roles } : undefined;
}

async function planRemove(ctx: Ctx, team: TeamFile): Promise<PersonChange | undefined> {
  const member = await pickMember(ctx, team, words.PICK_REMOVE);
  return member && { name: member.name, github: member.github, before: member.roles };
}

/**
 * Whether someone can be a product owner, which takes an account that can write to the shared repo. What to do about
 * `no-write` is for the caller to say; `unknown` has been said here.
 */
async function mayOwn(o: TeamCommandOptions, ctx: Ctx, now: TeamNow, login: string): Promise<"yes" | "no-write" | "unknown"> {
  const checked = await withGitHub(shared(o, now.repo), "check their access", async (src) => {
    const found = await fetchUser(src, login);
    return found === undefined ? "no-account" : (await fetchReach(src, found)) === "write" ? "yes" : "no-write";
  });
  if (checked.ok && checked.value !== "no-account") return checked.value;
  if (checked.ok) say(ctx, words.noAccount(login), "warning");
  else say(ctx, checked.text, "error");
  return "unknown";
}

function editOf({ name, github, before, after }: PersonChange): TeamEdit {
  if (after === undefined) return { kind: "remove", github };
  return before === undefined ? { kind: "add", member: { name, github, roles: [...after] } } : { kind: "roles", github, roles: [...after] };
}

type Proposed =
  | { kind: "stale" }
  | { kind: "refused"; why: Parameters<typeof words.editRefused>[0] }
  | { kind: "failed"; text: string }
  | { kind: "opened"; change: OpenedChange };

/** After a yes, reads the file again, and only if it is the blob that was shown does it open the pull request. */
async function applyChange(o: TeamCommandOptions, ctx: Ctx, shown: TeamNow, planned: PersonChange): Promise<Next> {
  if (shown.file.kind !== "ok") return "done";
  // A change the file can't take is refused now, not after the person has said yes to it.
  const edit = editOf(planned);
  const possible = editTeamFile(shown.file.text, edit);
  if (!possible.ok) {
    say(ctx, words.editRefused(possible.why), "warning");
    return "done";
  }
  if (!(await ctx.ui.confirm(changeWords.changeQuestion(planned, shown.login), changeWords.changeMessage(planned, shown.repo)))) return "done";

  const seen = shown.file.sha;
  const result = await withGitHub<Proposed>(shared(o, shown.repo), "open the change", async (src) => {
    const fresh = await fetchTeam(src);
    if (fresh.file.kind !== "ok" || fresh.file.sha !== seen) return { kind: "stale" };
    const edited = editTeamFile(fresh.file.text, edit);
    if (!edited.ok) return { kind: "refused", why: edited.why };
    const change = { path: TEAM_PATH, text: edited.text, sha: seen, title: changeWords.changeTitle(planned), what: changeWords.changeSummary(planned) };
    const opened = await proposeChange(src, fresh, change, o.now());
    return opened.ok ? { kind: "opened", change: opened } : { kind: "failed", text: opened.text };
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

  const settled = await settleChange(ctx, done.change, { done: changeWords.changeDone(planned), shared: shared(o, shown.repo), sleep: o.sleep });
  if (!settled.ok) say(ctx, settled.text, settled.level);
  else say(ctx, [settled.text, ...(await stillNeeded(o, shown, planned))].join("\n"));
  return "done";
}

/**
 * The line for a new team member who can't write to the repo yet, which being on the team doesn't change. It is part of
 * the notice on the change, because pi replaces a notice when another follows at once. None when it can't be found out.
 */
async function stillNeeded(o: TeamCommandOptions, now: TeamNow, change: PersonChange): Promise<string[]> {
  const added = change.before === undefined && !sameLogin(change.github, now.login);
  // A product owner was only offered with access.
  if (!added || change.after?.includes(PRODUCT_OWNER)) return [];
  const reach = await withGitHub(shared(o, now.repo), "check their access", (src) => fetchReach(src, change.github));
  return reach.ok && reach.value !== "write" ? [changeWords.needsAccess(change.github, now.repo)] : [];
}

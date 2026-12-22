import { isLogin, isRepoName, repoFromAddress, sameLogin } from "../github/address.js";
import type { GitHubSource } from "../github/client.js";
import { commitFiles, putFile, readFile } from "../github/files.js";
import { createRepo, fetchLogin, fetchOrgs, fetchReach, fetchUser } from "../github/repos.js";
import { PRODUCT } from "../product.js";
import { ensureSchemaCopy, settingsSchema, updateSettingsFile } from "../settings/index.js";
import { teamSettingsSpec, writeSeen } from "./settings.js";
import { fetchTeam, withGitHub, type Failure, type SharedEnv, type TeamNow } from "./shared.js";
import { PRODUCT_OWNER, newTeamFile, type Member } from "./team-file.js";
import * as words from "./words.js";

/** What a dialog can do, with no host type in it: `/team` and `/work` both bring their own. */
export interface Dialogs {
  select(title: string, options: string[]): Promise<string | undefined>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  confirm(title: string, message: string): Promise<boolean>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
}

export interface ConnectEnv extends Omit<SharedEnv, "repo"> {
  /** The team extension's folder, `builtinDir(stateDir, "team")`. */
  dir: string;
  productName: string;
}

export type ConnectOutcome = { kind: "connected"; repo: string } | { kind: "not-now" } | { kind: "failed"; text: string };

const NOT_NOW: ConnectOutcome = { kind: "not-now" };
const failed = (text: string): ConnectOutcome => ({ kind: "failed", text });
const TRIES = 3;
const RETRY_MS = 1000;
/** Calls that need no repo (who am I, which organizations) still ride on a source, which names one. */
const NO_REPO = "none/none";

const wait = (o: ConnectEnv, ms: number): Promise<void> => (o.sleep ?? ((delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay))))(ms);

function gh<T>(o: ConnectEnv, repo: string, doing: string, fn: (src: GitHubSource) => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
  return withGitHub({ ...o, repo }, doing, fn);
}

/**
 * Connects this person to their team's repo, or creates one with them: every question, confirmation and write goes
 * through `ui`. Nothing is written to GitHub before the person's yes, and nothing is saved here until the repo is ready.
 */
export async function connectTeam(ui: Dialogs, o: ConnectEnv): Promise<ConnectOutcome> {
  const choice = await ui.select(words.CONNECT_TITLE, [words.OPTION_HAVE, words.OPTION_CREATE, words.OPTION_NOT_NOW]);
  if (choice === words.OPTION_HAVE) return connectExisting(ui, o);
  if (choice === words.OPTION_CREATE) return createNew(ui, o);
  return NOT_NOW;
}

/**
 * Asks who the product owner is until the answer is one setup can keep: an account that exists and, when `repo` is
 * already there, can write to it (a repo about to be made has no one in it to check). Blank is the person themselves.
 */
async function askProductOwner(ui: Dialogs, o: ConnectEnv, login: string, repo?: string): Promise<string | ConnectOutcome> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const typed = await ui.input(words.PRODUCT_OWNER_TITLE, words.PRODUCT_OWNER_PLACEHOLDER);
    if (typed === undefined) return NOT_NOW;
    const name = typed.trim().replace(/^@/, "");
    if (name === "" || sameLogin(name, login)) return login;
    const checked = await gh(o, repo ?? NO_REPO, "check the product owner", async (src): Promise<{ found: string } | { why: string }> => {
      const found = isLogin(name) ? await fetchUser(src, name) : undefined;
      if (found === undefined) return { why: words.noAccount(name) };
      if (repo !== undefined && (await fetchReach(src, found)) !== "write") return { why: words.noOwnerReach(found, repo) };
      return { found };
    });
    if (!checked.ok) return failed(checked.text);
    if ("found" in checked.value) return checked.value.found;
    ui.notify(`${checked.value.why}\n${words.OWNER_OR_BLANK}`, "warning");
  }
  return failed(words.NO_PRODUCT_OWNER);
}

async function connectExisting(ui: Dialogs, o: ConnectEnv): Promise<ConnectOutcome> {
  let repo: string | undefined;
  for (let attempt = 0; attempt < 2 && repo === undefined; attempt += 1) {
    const typed = await ui.input(words.ADDRESS_TITLE, words.ADDRESS_PLACEHOLDER);
    if (typed === undefined || typed.trim() === "") return NOT_NOW;
    const candidate = repoFromAddress(typed.trim());
    if (isRepoName(candidate)) repo = candidate;
    else ui.notify(words.NOT_AN_ADDRESS, "warning");
  }
  if (repo === undefined) return failed(words.NOT_AN_ADDRESS_FAILED);
  return connectRepo(ui, o, repo);
}

/** Connects to a repo already chosen, written `owner/name`, and sets the team up there when it has none. */
export async function connectRepo(ui: Dialogs, o: ConnectEnv, repo: string): Promise<ConnectOutcome> {
  const looked = await gh(o, repo, "look at the team's repo", fetchTeam);
  if (!looked.ok) return failed(looked.text);
  const now = looked.value;
  if (!now.canWrite) return failed(words.cantWrite(now.repo));
  if (!now.isPrivate && !(await ui.confirm(words.PUBLIC_TITLE, words.publicMessage(now.repo)))) return NOT_NOW;

  if (now.file.kind === "unreadable") return failed(words.unreadableFile(now.repo, now.file.line));
  if (now.file.kind === "ok") {
    const { members, newer } = now.file.team;
    const listed = members.some((member) => sameLogin(member.github, now.login));
    return save(ui, o, now, { productOwner: now.productOwner, mainBranch: now.mainBranch }, words.joinedWords(now.repo, { listed, productOwner: now.productOwner, newer }));
  }

  const owner = await askProductOwner(ui, o, now.login, now.repo);
  if (typeof owner !== "string") return owner;
  if (!(await ui.confirm(words.setupTitle(now.repo), words.setupMessage(now.repo, owner, false)))) return NOT_NOW;
  return setUp(ui, o, now, owner, false);
}

/** The repo's name when the person doesn't choose one. */
const SUGGESTED_NAME = `${PRODUCT.command}-team`;

async function chooseOwner(ui: Dialogs, o: ConnectEnv, who: { login: string; orgs: string[] }): Promise<string | ConnectOutcome> {
  // A repo address has no underscore in its owner, so a managed company account's own name (`name_company`) can't hold the new repo.
  const owners = [who.login, ...who.orgs].filter((owner) => isRepoName(`${owner}/${SUGGESTED_NAME}`));
  const picked = await ui.select(words.OWNER_TITLE, [...owners, words.OPTION_ANOTHER]);
  if (picked === undefined) return NOT_NOW;
  if (picked !== words.OPTION_ANOTHER) return picked;
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const typed = (await ui.input(words.ACCOUNT_TITLE))?.trim().replace(/^@/, "");
    if (typed === undefined || typed === "") return NOT_NOW;
    const found = isLogin(typed) ? await gh(o, NO_REPO, "look up that account", (src) => fetchUser(src, typed)) : { ok: true as const, value: undefined };
    if (!found.ok) return failed(found.text);
    if (found.value !== undefined) return found.value;
    ui.notify(words.noAccount(typed), "warning");
  }
  return NOT_NOW;
}

async function createNew(ui: Dialogs, o: ConnectEnv): Promise<ConnectOutcome> {
  const who = await gh(o, NO_REPO, "look up your account", async (src) => ({ login: await fetchLogin(src), orgs: await fetchOrgs(src) }));
  if (!who.ok) return failed(who.text);
  const { login } = who.value;

  const owner = await chooseOwner(ui, o, who.value);
  if (typeof owner !== "string") return owner;

  let name: string | undefined;
  for (let attempt = 0; attempt < 2 && name === undefined; attempt += 1) {
    const typed = await ui.input(words.NAME_TITLE, SUGGESTED_NAME);
    if (typed === undefined) return NOT_NOW;
    const candidate = typed.trim() === "" ? SUGGESTED_NAME : typed.trim();
    if (isRepoName(`${owner}/${candidate}`)) name = candidate;
    else ui.notify(words.BAD_NAME, "warning");
  }
  if (name === undefined) return failed(words.BAD_NAME);

  const productOwner = await askProductOwner(ui, o, login);
  if (typeof productOwner !== "string") return productOwner;
  const wanted = `${owner}/${name}`;
  if (!(await ui.confirm(words.setupTitle(wanted), words.setupMessage(wanted, productOwner, true, productOwner !== login)))) return NOT_NOW;

  const made = await gh(o, wanted, "create the repo", (src) => createRepo(src, { owner, login, name, description: words.REPO_DESCRIPTION(o.productName) }));
  if (!made.ok) return failed(made.text);
  if (!made.value.ok) {
    if (made.value.why === "name-taken") return failed(words.nameTaken(wanted));
    if (await ui.confirm(words.NOT_ALLOWED_TITLE, words.notAllowedMessage(owner))) return connectExisting(ui, o);
    return failed(words.notAllowed(owner));
  }

  const looked = await gh(o, made.value.repo, "look at the new repo", fetchTeam);
  if (!looked.ok) return failed(looked.text);
  return setUp(ui, o, looked.value, productOwner, true);
}

type Committed = { ok: true; mainBranch: string } | { ok: false; why: "seed" | "refused" | "changed" };

/**
 * Puts the team's files in `now.repo` as one commit on the main branch (an empty repo is seeded with its README
 * first). The named product owner needs write access; if they have none, the person setting up takes the role and the
 * closing words say so.
 */
async function setUp(ui: Dialogs, o: ConnectEnv, now: TeamNow, named: string, created: boolean): Promise<ConnectOutcome> {
  const self = now.login;
  let productOwner = self;
  let replaced: string | undefined;
  if (!sameLogin(named, self)) {
    const reach = await gh(o, now.repo, "check the product owner's access", (src) => fetchReach(src, named));
    if (!reach.ok) return failed(reach.text);
    if (reach.value === "write") productOwner = named;
    else replaced = words.replacedOwnerWords(named, now.repo);
  }
  const members: Member[] =
    productOwner === self
      ? [{ name: self, github: self, roles: [PRODUCT_OWNER] }]
      : [
          { name: productOwner, github: productOwner, roles: [PRODUCT_OWNER] },
          { name: self, github: self, roles: [] },
        ];
  const team = newTeamFile({ name: now.repo.split("/")[1] ?? now.repo, members });

  const done = await gh<Committed>(o, now.repo, "set up the team", async (src) => {
    const readme = { path: "README.md", text: words.ROOT_README(o.productName) };
    const teamFile = { path: "team/team.yml", text: team };
    const starters = [
      { path: "team/instructions/README.md", text: words.INSTRUCTIONS_README },
      { path: "work/README.md", text: words.WORK_README },
    ];
    let mainBranch = now.mainBranch;
    let files = [teamFile, ...starters];
    if (now.empty) {
      const seeded = await putFile(src, { ...readme, message: words.SEED_COMMIT });
      if (!seeded.ok) return { ok: false, why: "seed" };
      mainBranch = (await fetchTeam(src)).mainBranch;
    } else if (created) {
      files = [readme, teamFile, ...starters];
    } else {
      const absent: typeof starters = [];
      for (const starter of [readme, ...starters]) {
        if ((await readFile(src, starter.path, mainBranch)) === undefined) absent.push(starter);
      }
      files = [teamFile, ...absent];
    }
    for (let attempt = 1; ; attempt += 1) {
      const committed = await commitFiles(src, { branch: mainBranch, files, message: words.SETUP_COMMIT });
      if (committed.ok) return { ok: true, mainBranch };
      if (committed.why === "changed") return { ok: false, why: "changed" };
      if (!created || attempt >= TRIES) return { ok: false, why: "refused" };
      await wait(o, RETRY_MS);
    }
  });
  if (!done.ok) return failed(done.text);
  if (!done.value.ok) {
    const why = done.value.why;
    return failed(why === "seed" ? words.SEED_REFUSED : why === "changed" ? words.setupChanged(now.repo) : words.setupRefused(now.repo));
  }
  return save(ui, o, now, { productOwner: productOwner === self, mainBranch: done.value.mainBranch }, words.setUpWords(now.repo, replaced));
}

/** Keeps the connection: the repo in `settings.json` and what was just seen. `closing` is what the person is told once it is kept. */
function save(ui: Dialogs, o: ConnectEnv, now: TeamNow, seen: { productOwner: boolean; mainBranch: string }, closing: string): ConnectOutcome {
  const problem = updateSettingsFile(o.dir, { repo: now.repo });
  if (problem !== undefined) return failed(problem);
  const schema = ensureSchemaCopy(o.dir, settingsSchema(`${o.productName} team settings`, teamSettingsSpec));
  if (schema !== undefined) ui.notify(schema, "warning");
  writeSeen(o.dir, { repo: now.repo, login: now.login, ...seen });
  ui.notify(closing, "info");
  return { kind: "connected", repo: now.repo };
}

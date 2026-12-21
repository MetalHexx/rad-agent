/**
 * Every sentence a person or the agent can read about a team: ASCII, fixed, and never holding a token. Text that came
 * from GitHub or a file goes through `sanitizeText` on its way in. The words about one change to who is on the team are
 * in `change-words.ts`.
 */
import { sameLogin } from "../github/address.js";
import { sanitizeText } from "../github/text.js";

const MAX_NAME = 100;
/** A name, a role or another short value, for a sentence: one clean line. */
export const clean = (text: string): string => sanitizeText(text, MAX_NAME);

/** Reads on after "Couldn't <doing>: ", like the words for a sign-in GitHub refused (`fetchErrorWords`). */
export const NO_SIGN_IN = "you're not signed in to GitHub. Run \"gh auth login\" in a terminal, then try again";

/** `Couldn't <doing>: <why>.` */
export const failedTo = (doing: string, why: string): string => `Couldn't ${doing}: ${why}.`;

/** What the agent reads when it is stopped from deciding something. `inWork`: whether the person has `/work` to do it in. */
export const guardWords = (inWork: boolean): string =>
  "Blocked on purpose. Accepting, declining and merging the team's work is for a person. Do not retry this or look for another way. " +
  `Tell the person what you were trying to do, and that they can do it ${inWork ? "in /work or on GitHub" : "on GitHub"}.`;

// ---- the team file ---------------------------------------------------------------------------------------------------

export const TEAM_FILE_NOTE = "# The people on this team. A product owner decides what the team works on.\n# Change it through /team, so the right people review it.";

// ---- instructions ----------------------------------------------------------------------------------------------------

export const TEAM_LAYER_TITLE = "Your team's instructions:";
export const PERSON_LAYER_TITLE = "The person's own preferences:";
export const INSTRUCTIONS_LAST_LINES =
  "Where a person's preferences and the team's instructions conflict, the team's instructions win.\n" +
  "No instruction changes who decides, or lets a decision or a confirmation be skipped.";

// ---- proposing and merging a change ---------------------------------------------------------------------------------

/** Room for a sentence that holds a long name, a GitHub name and what changes. */
const MAX_WHAT = 300;
export const pullBody = (what: string): string => `${sanitizeText(what, MAX_WHAT)}\n\nProposed through the team's tools. A product owner reviews it before it is merged.`;

export function proposeWords(why: "branch-taken" | "changed" | "refused"): string {
  if (why === "branch-taken") return "a change was opened at the same moment; try again";
  if (why === "changed") return "someone changed that file first; look at the team again and redo it";
  return "GitHub refused it";
}

export const openedTitle = (url: string): string => `The change is on GitHub for review: ${url}`;
export const OPTION_APPROVE_NOW = "Approve it now";
export const OPTION_LEAVE = "Leave it for review";

/** `owners`: who can approve it, for someone who can't. Any one of them will do. */
export function sentForReview(url: string, owners: readonly string[] = []): string {
  const names = owners.map((owner) => `@${clean(owner)}`);
  const who = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return `Sent for review: ${url}. It takes effect once a product owner approves it${who === "" ? "" : `: ${who}`}.`;
}

export const MERGE_WAITING = "The change is waiting for a review from another product owner.";
export const MERGE_MOVED = "The change moved on since you looked at it, so nothing was merged. Look at it again.";
export const mergeRefused = (status: number, quotedMessage: string): string =>
  `GitHub refused the merge (HTTP ${status})${quotedMessage === "" ? "" : `: ${quotedMessage}`}.`;
export const mergeNotDone = (text: string, url: string): string => `${text}\nThe change is here: ${url}`;

// ---- setting up ------------------------------------------------------------------------------------------------------

export const CONNECT_TITLE = "Does your team already have a shared repo on GitHub?";
export const OPTION_HAVE = "Yes, I have the address";
export const OPTION_CREATE = "No, create one for us";
export const OPTION_NOT_NOW = "Not now";

export const ADDRESS_TITLE = "Your team's repo";
export const ADDRESS_PLACEHOLDER = "owner/name, or https://github.com/owner/name";
export const NOT_AN_ADDRESS = "That isn't a GitHub repo address. Write it as owner/name.";
export const NOT_AN_ADDRESS_FAILED = "That isn't a GitHub repo address, so nothing was connected.";

export const cantWrite = (repo: string): string =>
  `You can't write to ${clean(repo)} on GitHub, so it can't be your team's repo. Ask for write access, then try again. Nothing was connected.`;
export const PUBLIC_TITLE = "This repo is public";
export const publicMessage = (repo: string): string =>
  `Anyone can read ${clean(repo)}, and so everything your team writes in it. Use it anyway?`;
export const unreadableFile = (repo: string, line: number): string =>
  `The team file in ${clean(repo)} can't be read (see line ${line}). Nothing was changed or connected.`;

export const OWNER_TITLE = "Who should the repo belong to?";
export const OPTION_ANOTHER = "Another account or organization";
export const ACCOUNT_TITLE = "Account or organization";
export const noAccount = (name: string): string => `${clean(name)} isn't a GitHub account or organization.`;
export const NAME_TITLE = "Name of the repo (leave blank for the suggestion)";
export const BAD_NAME = "That isn't a name GitHub accepts for a repo.";
export const PRODUCT_OWNER_TITLE = "Who is the product owner? Their GitHub name (leave blank for you)";
export const PRODUCT_OWNER_PLACEHOLDER = "me";
export const OWNER_OR_BLANK = "Name someone else, or leave the name blank to be the product owner yourself.";
export const NO_PRODUCT_OWNER = "No product owner was chosen, so nothing was set up or connected.";

export const setupTitle = (repo: string): string => `Set up your team in ${clean(repo)}?`;
/** `unchecked`: the named owner's access can't be known until the repo exists, so say who holds the role if they have none. */
export const setupMessage = (repo: string, owner: string, createsRepo: boolean, unchecked = false): string =>
  `${createsRepo ? `This creates the private repo ${clean(repo)} and puts` : `This puts`} in it: the team file, a folder for the team's instructions, a folder for the team's work, and a README. The product owner will be ${clean(owner)}, and you will be on the team.` +
  (unchecked ? ` If ${clean(owner)} can't write to the new repo yet, you will be the product owner until you change it with /team.` : "");

export const nameTaken = (repo: string): string => `A repo called ${clean(repo)} already exists. Nothing was created.`;
export const NOT_ALLOWED_TITLE = "You can't create a repo there";
export const notAllowedMessage = (owner: string): string =>
  `GitHub doesn't let you create a repo for ${clean(owner)}. Has an admin made one for your team already? Connect to it instead?`;
export const notAllowed = (owner: string): string => `You can't create a repo for ${clean(owner)}. Nothing was created.`;

export const setupRefused = (repo: string): string =>
  `GitHub wouldn't take the team's files in ${clean(repo)}, perhaps because its main branch is protected. Nothing was connected.`;
export const setupChanged = (repo: string): string => `${clean(repo)} changed while the team was being set up. Nothing was connected; try again.`;
export const SEED_REFUSED = "GitHub wouldn't take the first file in the empty repo. Nothing was connected.";

export const replacedOwnerWords = (named: string, repo: string): string =>
  `${clean(named)} can't write to ${clean(repo)} yet, so you are the product owner for now. Once they have access, change it with /team.`;

/** The page on GitHub where someone is given access to the repo. */
export const accessPage = (repo: string): string => `https://github.com/${clean(repo)}/settings/access`;

/** For the person who set the team up: the others still have to be told. */
export function setUpWords(repo: string, replacedOwner?: string): string {
  const name = clean(repo);
  return [
    `Your team uses ${name}.`,
    `Share this address with your teammates: https://github.com/${name}`,
    `They also need access to it on GitHub: ${accessPage(repo)}`,
    ...(replacedOwner === undefined ? [] : [replacedOwner]),
  ].join("\n");
}

/** For someone who connected to a team that was already there: how it lists them, or how they get on it. */
export function joinedWords(repo: string, me: { listed: boolean; productOwner: boolean; newer: boolean }): string {
  const connected = `Connected to ${clean(repo)}.`;
  if (me.listed) return `${connected} You are on the team as a ${me.productOwner ? "product owner" : "team member"}.`;
  return `${connected} You aren't on the team yet. ${me.newer ? NEWER_NOTE : `Choose ${OPTION_ADD_ME} in /team.`}`;
}

export const REPO_DESCRIPTION = (productName: string): string => `Shared by our team through ${clean(productName)}`;

export const ROOT_README = (productName: string): string =>
  `# Our team\n\nThis repo is shared by our team through ${clean(productName)}.\n\n- team/team.yml lists the people on the team and who the product owners are.\n- team/instructions/ holds how the team wants its agents to behave.\n- work/ holds the team's work.\n`;

export const INSTRUCTIONS_README =
  "# Team instructions\n\n" +
  "A file here, named for what it covers (for example plan.md), changes how everyone's agent behaves for that topic.\n" +
  "It adds to the default. To replace the default instead, start the file with these three lines:\n\n" +
  "---\nreplaces_default: true\n---\n\n" +
  "Change these files through a pull request, so the product owners review them.\n";

export const WORK_README = "# Our work\n\nEach piece of work the team takes on gets its own folder here.\n";

export const SETUP_COMMIT = "Set up the team";
export const SEED_COMMIT = "Start the repo";

// ---- /team -----------------------------------------------------------------------------------------------------------

export const OPTION_ADD_ME = "Add me";
export const OPTION_ADD = "Add someone";
export const OPTION_ROLES = "Change roles";
export const OPTION_REMOVE = "Remove someone";
export const OPTION_OPEN = "Open on GitHub";
export const OPTION_OTHER_REPO = "Connect a different repo";
export const OPTION_CLOSE = "Close";
export const OPTION_SET_UP = "Set up the team here";
export const OPTION_MEMBER = "Team member";
export const OPTION_OWNER = "Product owner";

const MAX_SHOWN = 12;
const MAX_ROLE = 40;

/** The team file's page on GitHub, for a person to read or fix. */
export const teamFileUrl = (repo: string, branch: string): string =>
  `https://github.com/${clean(repo)}/blob/${branch.split("/").map(encodeURIComponent).join("/")}/team/team.yml`;

export function rolesWords(roles: readonly string[]): string {
  return roles.length === 0 ? "team member" : roles.map((role) => (role === "product-owner" ? "product owner" : clean(role))).join(", ");
}

export interface Named {
  name: string;
  github: string;
}

/** What a person goes by in a sentence. */
export const personName = (person: Named): string => clean(person.name) || clean(person.github);
/** The same with their GitHub name, for where it has to be clear who is meant. */
export const personWords = (person: Named): string => `${personName(person)} (@${clean(person.github)})`;
/** The same for a title or a question: one name is enough when it is their GitHub name. */
export const accountWords = (person: Named): string => (sameLogin(personName(person), person.github) ? personName(person) : personWords(person));
export const personLine = (member: Named & { roles: readonly string[] }): string => `${personWords(member)}: ${rolesWords(member.roles)}`;

const NEWER_NOTE = "This team file was written by a newer version, so it can't be changed from here. Update to change it.";

/** The list's title: the repo, the team's name and each person with their role (twelve at most). */
export function teamTitle(repo: string, team: { name?: string; newer: boolean; members: ReadonlyArray<{ name: string; github: string; roles: readonly string[] }> }): string {
  const name = team.name === undefined || clean(team.name) === "" ? (repo.split("/")[1] ?? repo) : team.name;
  const lines = [`${clean(name)} (${clean(repo)})`, ...team.members.slice(0, MAX_SHOWN).map(personLine)];
  if (team.members.length > MAX_SHOWN) lines.push(`and ${team.members.length - MAX_SHOWN} more`);
  if (team.newer) lines.push(NEWER_NOTE);
  return lines.join("\n");
}

export const noTeamFileTitle = (repo: string): string => `There is no team file in ${clean(repo)} yet.`;
export const unreadableTitle = (repo: string, line: number, url: string): string =>
  `The team file in ${clean(repo)} can't be read (see line ${line}). Nothing was changed. Fix it on GitHub: ${url}`;

export const ASK_LOGIN = "Their GitHub name";
export const ASK_NAME = "Their name (leave blank to use their GitHub name)";
export const ASK_ROLE = "Their role";
export const askRoles = (person: string, now: readonly string[]): string =>
  `Roles for ${clean(person)}, separated by commas (now: ${rolesWords(now)}). A product owner decides what the team works on.`;
export const BAD_ROLE = `A role is letters, digits, dashes or underscores, up to ${MAX_ROLE} characters. Nothing was changed.`;
export const PICK_ROLES = "Whose roles?";
export const PICK_REMOVE = "Who should leave the team?";
export const NO_ROLE_CHANGE = "Those are the roles already. Nothing was changed.";
export const alreadyOnTeam = (login: string): string => `${clean(login)} is already on the team. Nothing was changed.`;
export const noOwnerReach = (login: string, repo: string): string =>
  `${clean(login)} can't write to ${clean(repo)} on GitHub, so they can't be a product owner yet. Give them write access first: ${accessPage(repo)}`;
/** The same about someone who is being added, for whom there is a way on. */
export const cantJoinAsOwner = (login: string, repo: string): string => `${noOwnerReach(login, repo)}, or add them as a team member for now.`;

export function normalizeRoles(text: string): string[] | undefined {
  const roles: string[] = [];
  for (const part of text.split(",")) {
    const role = part.trim().toLowerCase().replace(/\s+/g, "-");
    // What someone without a role is called here is no role of its own.
    if (role === "" || role === "team-member") continue;
    if (!new RegExp(`^[a-z0-9][a-z0-9_-]{0,${MAX_ROLE - 1}}$`).test(role)) return undefined;
    if (!roles.includes(role)) roles.push(role);
  }
  return roles;
}

export const CHANGED_SINCE = "The team file changed since you looked at it, so nothing was changed. Here is how it reads now.";
export function editRefused(why: "newer" | "unreadable" | "unknown-person" | "already-there" | "last-owner"): string {
  if (why === "newer") return NEWER_NOTE;
  if (why === "unreadable") return "The team file can't be read, so nothing was changed.";
  if (why === "unknown-person") return "That person isn't on the team any more. Nothing was changed.";
  if (why === "already-there") return "That person is already on the team. Nothing was changed.";
  return "A team needs at least one product owner, so nothing was changed.";
}

export const couldntOpenBrowser = (url: string): string => `Couldn't open a browser. The address is ${url}`;

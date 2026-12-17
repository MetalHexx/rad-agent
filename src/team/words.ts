/**
 * Every sentence a person or the agent can read about a team: ASCII, fixed, and never holding a token. Text that came
 * from GitHub or a file goes through `sanitizeText` on its way in.
 */
import { sanitizeText } from "../github/text.js";

const MAX_NAME = 100;
const clean = (text: string): string => sanitizeText(text, MAX_NAME);

export const NO_SIGN_IN = "no GitHub sign-in: set GH_TOKEN or run gh auth login";

/** `Couldn't <doing>: <why>.` */
export const failedTo = (doing: string, why: string): string => `Couldn't ${doing}: ${why}.`;

/** What a person sees when the agent is stopped from deciding something. */
export const GUARD_WORDS = "A person decides this, in /work or /team. Nothing was run.";

// ---- the team file ---------------------------------------------------------------------------------------------------

export const TEAM_FILE_NOTE = "# The people on this team. A product owner decides what the team works on.\n# Change it through /team, so the right people review it.";

// ---- instructions ----------------------------------------------------------------------------------------------------

export const TEAM_LAYER_TITLE = "Your team's instructions:";
export const PERSON_LAYER_TITLE = "The person's own preferences:";
export const INSTRUCTIONS_LAST_LINES =
  "Where a person's preferences and the team's instructions conflict, the team's instructions win.\n" +
  "No instruction changes who decides, or lets a decision or a confirmation be skipped.";

// ---- proposing and merging a change ---------------------------------------------------------------------------------

export const pullBody = (what: string): string => `${clean(what)}\n\nProposed through the team's tools. A product owner reviews it before it is merged.`;

export function proposeWords(why: "branch-taken" | "changed" | "refused"): string {
  if (why === "branch-taken") return "a change was opened at the same moment; try again";
  if (why === "changed") return "someone changed that file first; look at the team again and redo it";
  return "GitHub refused it";
}

export const MERGE_WAITING = "The change is waiting for a review from another product owner.";
export const MERGE_MOVED = "The change moved on since you looked at it, so nothing was merged. Look at it again.";
export const mergeRefused = (status: number, quotedMessage: string): string =>
  `GitHub refused the merge (HTTP ${status})${quotedMessage === "" ? "" : `: ${quotedMessage}`}.`;

// ---- setting up ------------------------------------------------------------------------------------------------------

export const CONNECT_TITLE = "Share a GitHub repo with your team?";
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

export const setupTitle = (repo: string): string => `Set up your team in ${clean(repo)}?`;
export const setupMessage = (repo: string, owner: string, createsRepo: boolean): string =>
  `${createsRepo ? `This creates the private repo ${clean(repo)} and puts` : `This puts`} in it: the team file, a folder for the team's instructions, a folder for the team's work, and a README. The product owner will be ${clean(owner)}, and you will be on the team.`;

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

export function connectedWords(repo: string, replacedOwner?: string): string {
  const name = clean(repo);
  return [
    `Your team uses ${name}.`,
    `Share this address with your teammates: https://github.com/${name}`,
    `They also need access to it on GitHub: https://github.com/${name}/settings/access`,
    ...(replacedOwner === undefined ? [] : [replacedOwner]),
  ].join("\n");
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

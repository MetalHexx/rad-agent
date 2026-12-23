/**
 * Every sentence about one change to who is on the team: what the person is asked, the title and description of the pull
 * request, and how it reads once it is done. ASCII, like `words.ts`.
 */
import { sameLogin } from "../github/address.js";
import { clean } from "../github/text.js";
import { PRODUCT_OWNER } from "./team-file.js";
import { accessPage, accountWords, personName, personWords, rolesWords, type Named } from "./words.js";

/** One person's place on the team, before and after a change. */
export interface PersonChange extends Named {
  /** Their roles now. Left out when they aren't on the team. */
  before?: readonly string[];
  /** Their roles after it. Left out when they leave the team. */
  after?: readonly string[];
}

type Kind = "join" | "join as owner" | "leave" | "become owner" | "stop as owner" | "other roles";

/** Each kind of change: what it does, for a title or a question, and how it reads once it is done. */
const KINDS: Record<Kind, { does: (who: string) => string; done: (who: string, roles: string) => string }> = {
  join: { does: (who) => `Add ${who} to the team`, done: (who) => `${who} is on the team.` },
  "join as owner": { does: (who) => `Add ${who} to the team as a product owner`, done: (who) => `${who} is on the team as a product owner.` },
  leave: { does: (who) => `Remove ${who} from the team`, done: (who) => `${who} is no longer on the team.` },
  "become owner": { does: (who) => `Make ${who} a product owner`, done: (who) => `${who} is now a product owner.` },
  "stop as owner": { does: (who) => `Remove ${who} as a product owner`, done: (who) => `${who} is no longer a product owner.` },
  "other roles": { does: (who) => `Change the roles of ${who}`, done: (who, roles) => `${who}'s roles are now: ${roles}.` },
};

const besidesOwner = (roles: readonly string[]): string =>
  roles
    .filter((role) => role !== PRODUCT_OWNER)
    .sort()
    .join();

/** A change to the product owner's role and to another one at once is "other roles", so that no title leaves half of it out. */
function kindOf({ before, after }: PersonChange): Kind {
  if (after === undefined) return "leave";
  const owner = after.includes(PRODUCT_OWNER);
  if (before === undefined) return owner ? "join as owner" : "join";
  if (besidesOwner(before) !== besidesOwner(after)) return "other roles";
  return owner ? "become owner" : "stop as owner";
}

/** What the change does: the title of its pull request. It names the account, because that is what gets the role, whatever the name beside it. */
export const changeTitle = (c: PersonChange): string => KINDS[kindOf(c)].does(accountWords(c));

/** The same as a question for `login`, who is "you" when they add themselves. */
export function changeQuestion(c: PersonChange, login: string): string {
  const self = c.before === undefined && sameLogin(c.github, login);
  return `${KINDS[kindOf(c)].does(self ? "you" : accountWords(c))}?`;
}

const placeWords = (roles: readonly string[] | undefined): string => (roles === undefined ? "not on the team" : rolesWords(roles));

export const changeMessage = (c: PersonChange, repo: string): string =>
  `This sends the change to ${clean(repo)} on GitHub for review.\nNow: ${placeWords(c.before)}\nAfter: ${placeWords(c.after)}`;

/** The change in a sentence, for the description of its pull request. */
export function changeSummary(c: PersonChange): string {
  const who = personWords(c);
  if (c.after === undefined) return `${who} leaves the team. Until now: ${placeWords(c.before)}.`;
  if (c.before === undefined) return `${who} joins the team as a ${rolesWords(c.after)}.`;
  return `${who} goes from ${rolesWords(c.before)} to ${rolesWords(c.after)}.`;
}

export const changeDone = (c: PersonChange): string => `Done. ${KINDS[kindOf(c)].done(personName(c), placeWords(c.after))}`;

/** Being on the team gives nobody access to its repo, and GitHub is where that is given. */
export const needsAccess = (login: string, repo: string): string => `${clean(login)} also needs access to ${clean(repo)} on GitHub: ${accessPage(repo)}`;

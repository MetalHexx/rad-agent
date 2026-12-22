/**
 * Every sentence a person or the agent reads about work items: ASCII, fixed, never holding a token. Screen words are
 * intent, work item, draft, submit, accept, request changes, needs revision, revise and decline; branch, merge and pull
 * request appear only beside a GitHub link. Text that came from GitHub or a document goes through `text.ts` on its way
 * in. What is put together from these for the agent is in `agent-words.ts`, and the words about its instructions are in
 * `instruction-words.ts`.
 */
import { sameLogin } from "../github/address.js";
import { clean } from "../github/text.js";
import { PRODUCT } from "../product.js";
import type { TeamNow } from "../team/shared.js";
import { accountWords, type Named } from "../team/words.js";
import { changesBetween, type ChangedLine } from "./changes.js";
import type { Did, HistoryEntry } from "./history.js";
import { ownersOf, type ActionId, type Decision, type HandedOver, type WorkState } from "./state.js";
import { cleanBlock, titleWords } from "./text.js";

/** Shown for an author, reviewer or actor GitHub no longer knows. */
export const SOMEONE = "someone";

// ---- states, lists and the panel -------------------------------------------------------------------------------------

const STATE_WORDS: Record<WorkState, string> = {
  draft: "a draft, not submitted yet",
  waiting: "waiting for a product owner to decide",
  "needs-revision": "needs revision",
  accepted: "accepted",
  declined: "declined",
};
export const STATE_SHORT: Record<WorkState, string> = { draft: "draft", waiting: "waiting", "needs-revision": "needs revision", accepted: "accepted", declined: "declined" };

/** Someone who decided on GitHub, and whether they are a product owner. */
export interface Decider {
  by: string;
  productOwner: boolean;
}

/** The state in words. A decision made on GitHub by someone who is not a product owner names them and says so. */
export function stateWords(state: WorkState, decided?: Decider): string {
  if (decided !== undefined && !decided.productOwner && (state === "accepted" || state === "declined")) {
    return `${STATE_SHORT[state]} on GitHub by ${clean(decided.by)}, who is not a product owner`;
  }
  return STATE_WORDS[state];
}

export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * People's names in a sentence: "A", "A and B", "A, B and C". Past `limit` the rest are counted, "A, B and 2 others",
 * but never just one, whose name is no longer than "1 other".
 */
const joinedNames = (names: readonly string[], limit = Number.POSITIVE_INFINITY): string => {
  const cleaned = names.map(clean);
  const parts = cleaned.length <= limit + 1 ? cleaned : [...cleaned.slice(0, limit), `${cleaned.length - limit} others`];
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
};

/** How long ago, in the largest whole unit. */
export function agoWords(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "some time ago";
  const seconds = Math.max(0, (now.getTime() - then) / 1000);
  if (seconds < 60) return "just now";
  const units: Array<[number, string]> = [
    [365 * 86400, "year"],
    [30 * 86400, "month"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) if (seconds >= size) return `${plural(Math.floor(seconds / size), name, `${name}s`)} ago`;
  return "just now";
}

export interface Listed {
  title: string;
  author: string;
  state: WorkState;
  updated: string;
  waitingOn: readonly string[];
  requestedBy?: string;
}

/** The most names that are spelled out of those an item waits for, or of those who asked for changes to it. */
const WAITING_NAMES = 2;

/** The product owners who requested changes, for a field and for what the agent is told. */
export const requestersWords = (names: readonly string[]): string => joinedNames(names, WAITING_NAMES);

/** Who a waiting item waits for, to the person looking: any product owner can decide, so for them it is "you". */
const waitingWords = (waitingOn: readonly string[], productOwner: boolean): string => {
  if (productOwner) return "waiting for you";
  return waitingOn.length === 0 ? "waiting for a product owner" : `waiting for ${joinedNames(waitingOn, WAITING_NAMES)}`;
};

/** Where an item stands, to the person looking. */
const standsWords = (item: Pick<Listed, "state" | "waitingOn">, productOwner: boolean): string =>
  item.state === "waiting" ? waitingWords(item.waitingOn, productOwner) : STATE_SHORT[item.state];

/**
 * One row of a list, for the person looking: the title, then where it stands, who asked for it and when it last
 * changed. On their own there is no need to say who asked, but there is to say who requested changes.
 */
export function listLabel(item: Listed, viewer: { login: string; productOwner: boolean }, now: Date): string {
  const facts = [standsWords(item, viewer.productOwner)];
  if (!sameLogin(item.author, viewer.login)) facts.push(`asked by ${clean(item.author)}`);
  else if (item.requestedBy !== undefined) facts.push(`requested by ${clean(item.requestedBy)}`);
  return `${titleWords(item.title)} (${[...facts, agoWords(item.updated, now)].join(", ")})`;
}

/** What to say at startup about a board; nothing to say gives nothing. */
export function boardNotice(board: { waitingForMe: ReadonlyArray<{ state: WorkState }> }): string | undefined {
  const waiting = board.waitingForMe.filter((item) => item.state === "waiting").length;
  const toRevise = board.waitingForMe.filter((item) => item.state === "needs-revision").length;
  const parts: string[] = [];
  if (waiting > 0) parts.push(`${plural(waiting, "intent is", "intents are")} waiting for you to decide.`);
  if (toRevise > 0) parts.push(`${plural(toRevise, "of your intents needs", "of your intents need")} revision.`);
  return parts.length === 0 ? undefined : `${parts.join(" ")} Open /work to see ${waiting + toRevise === 1 ? "it" : "them"}.`;
}

// ---- what the panel shows of an intent -------------------------------------------------------------------------------

export const FIELDS = {
  status: "Status",
  started: "Started",
  askedBy: "Asked by",
  updated: "Updated",
  domain: "Domain",
  domains: "Domains",
  requestedBy: "Requested by",
  acceptedBy: "Accepted by",
  declinedBy: "Declined by",
  comments: "Comments",
} as const;
export const NO_COMMENTS = "None";

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export const statusWords = (item: Pick<Listed, "state" | "waitingOn">, productOwner: boolean): string => capital(standsWords(item, productOwner));

/** A person in a field: their own name says so, and so does a decision made by someone who is not a product owner. */
export function personWords(login: string, viewer: string, productOwner = true): string {
  const notes = [...(sameLogin(login, viewer) ? ["you"] : []), ...(productOwner ? [] : ["not a product owner"])];
  return `${clean(login)}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`;
}

/** The label of an entry a team keeps at the top of its intents: `tested_by` is "Tested by". */
export const entryLabel = (name: string): string => capital(name.replace(/[_-]+/g, " ").trim());

/** A person in a heading. */
const headed = (login: string, viewer: string): string => (sameLogin(login, viewer) ? "YOU" : clean(login).toUpperCase());
export const whyDeclined = (by: string, viewer: string): string => `WHY ${headed(by, viewer)} DECLINED IT`;
export const askedToChange = (by: string, author: string, viewer: string): string => `WHAT ${headed(by, viewer)} ASKED ${headed(author, viewer)} TO CHANGE`;
export const changedSinceRequest = (by: string, viewer: string): string => `CHANGED SINCE ${headed(by, viewer)} REQUESTED CHANGES`;
export const CHANGED_SINCE_LOOK = "CHANGED SINCE YOU LAST LOOKED";
export const HISTORY = "HISTORY";
export const ALSO_AT_THE_TOP = "ALSO AT THE TOP OF THE FILE";
export const OTHER_FILES = "OTHER FILES THAT COME WITH IT";
export const OTHER_FILES_TOO = "Accepting the intent takes these in too. Read them on GitHub first.";
export const unreadableWords = (url: string): string => `This intent can't be shown here: its document is missing or too large for GitHub to send. Open it on GitHub: ${url}`;

const CHANGES_NOT_SAID = "They didn't say what to change.";
/** What a request for changes says. One made on GitHub can hold only comments on lines, and then has no text of its own. */
export const requestedText = (text: string): string => (text.trim() === "" ? CHANGES_NOT_SAID : text);

/**
 * What the panel says over an intent that was just saved: a save goes to nobody, so what is left to do. `next` is the
 * button the person takes it further with, if they have one.
 */
export function savedMessage(item: Pick<Listed, "state" | "author" | "waitingOn"> & { standing: readonly string[]; team: TeamNow }, next: "submit" | "accept" | undefined): string {
  const { state, author, waitingOn, standing, team } = item;
  if (state === "needs-revision" && standing.length > 0 && next === "submit") {
    // Submitting asks every owner but the author, so the ones who still have to be asked are those whose request stands and who are not saving.
    const others = standing.filter((who) => !sameLogin(who, team.login));
    if (others.length === 0) return `Saved. Choose ${LABELS.submit} to send it for review again.`;
    return `Saved. ${requestersWords(others)} ${others.length === 1 ? "hasn't" : "haven't"} been asked to look again. Choose ${LABELS.submit} to send it.`;
  }
  if (state === "needs-revision" && next === "accept") return `Saved. Choose ${LABELS.accept} when it's ready.`;
  if (state === "draft") {
    if (next === "submit") return `Saved as a draft. Nobody has been asked to look at it yet. Choose ${LABELS.submit} to send it.`;
    if (next === "accept") return `Saved as a draft. Choose ${LABELS.accept} when it's ready.`;
    // It is its author's to take further, with the button that person has.
    if (author !== SOMEONE) return `Saved. ${clean(author)} can ${ACTION_VERBS[ownersOf(team)(author) ? "accept" : "submit"]} it when it's ready.`;
  }
  if (state === "waiting") {
    if (team.productOwner) return "Saved. This is the new version.";
    if (waitingOn.length > 0) return `Saved. ${joinedNames(waitingOn, WAITING_NAMES)} will see the new version.`;
  }
  return "Saved.";
}

/** The same when someone else's save came right after it: over their text, and for the agent, whose own is no longer there. */
export const OVERTAKEN = "Saved, but someone else saved another version right after it. That one is below.";
export const OVERTAKEN_FOR_AGENT = "Someone else saved another version right after it, and that is the one there now. Read it before you change anything.";

// ---- GitHub's own text -----------------------------------------------------------------------------------------------

/** The description of the pull request that submitting opens: the document's address, who asked, and how to decide on GitHub. */
export const pullDescription = (o: { asker: string; url: string }): string =>
  `${clean(o.asker)} asked for this intent. The document: ${o.url}\n\nTo decide here on GitHub: approve and merge to accept it, request changes to ask for a revision, or close it to decline it.\n\nSubmitted through ${clean(PRODUCT.name)}.`;

export const startedCommit = (title: string): string => `Start intent: ${titleWords(title)}`;
export const savedCommit = (title: string): string => `Update intent: ${titleWords(title)}`;
export const mergeTitle = (title: string): string => titleWords(title);
export const mergeMessage = (asker: string, accepter: string): string => `Asked by ${clean(asker)}. Accepted by ${clean(accepter)}.`;
export const declineComment = (reason: string): string => `Declined: ${reason}`;
/** The comment that goes with asking someone to look: what is posted, and what the person is shown first. None without a note. */
export function askComment(login: string, note: string | undefined): string | undefined {
  const text = cleanBlock(note ?? "", 1000);
  return text === "" ? undefined : `@${clean(login)} ${text}`;
}

/** The changes as they are posted, and as the person is shown them first: a line each, without empty ones. */
export const changesToPost = (changes: readonly string[]): string[] => changes.map((change) => cleanBlock(change, 500).replace(/\s*\n\s*/g, " ")).filter((change) => change !== "");
/** The reason for a decline, the same way. */
export const reasonToPost = (reason: string): string => cleanBlock(reason, 1000);

/** The reason out of a `Declined: <reason>` comment, or undefined for any other comment. */
export const declineReasonOf = (comment: string): string | undefined => (comment.startsWith("Declined:") ? comment.slice("Declined:".length).trim() : undefined);

// ---- saving ----------------------------------------------------------------------------------------------------------

export const NEEDS_TITLE = "An intent needs a title. Nothing was saved.";
export const cantStart = (repo: string): string => `You can't write to ${clean(repo)} on GitHub, so you can't start work there. Ask for write access.`;
export const NO_MAIN = "The team's repo has nothing in it yet. Set the team up first.";
export const NAMES_TAKEN = "Too many intents with that title were started today. Use a different title.";
export const startRefused = (why: "changed" | "refused"): string =>
  why === "changed" ? "Someone changed the new intent while it was being saved. Nothing was started." : "GitHub wouldn't take the new intent's document. Nothing was started.";
export const saveRefused = "GitHub wouldn't take the new version. Nothing was saved.";
export const GONE = "That intent isn't there any more, or you can't see it. Nothing was done.";
export const savedAfterAll = "The new version is saved, but GitHub no longer shows the intent.";
export const decidedNoSave = (url: string): string => `This intent was already decided, so it can't be saved here for now. It can be edited on GitHub: ${url}`;
export const unreadableNoSave = (url: string): string => `This intent can't be read here, so it can't be saved. It can be edited on GitHub: ${url}`;
export const CHANGED_SAVE = "Someone saved a newer version first, so nothing was overwritten. Here is how it reads now.";

// ---- deciding --------------------------------------------------------------------------------------------------------

const ACTION_VERBS: Record<Decision, string> = { accept: "accept", submit: "submit", "request-changes": "request changes on", decline: "decline" };

const REFUSED: Record<Decision, string> = { accept: "Not accepted.", submit: "Not submitted.", "request-changes": "Nothing was sent.", decline: "Not declined." };
/** Why something wasn't done: the text is another one than the person, or the agent, read. Whoever says it shows the new one under it. */
export const changedMeanwhile = (action: Decision): string => `${REFUSED[action]} This changed since you last looked at it. The new version is below.`;

/** Why something wasn't done although the text is the one the person read: GitHub got another commit in between. */
export const savedMeanwhile = (action: Decision): string => `${REFUSED[action]} It was saved again at the same moment. What it says is the same, so try again.`;

export const noLonger = (action: Decision): string => `You can't ${ACTION_VERBS[action]} this intent any more. Look at it again.`;

export function decidedAlready(state: WorkState, decided: Decider | undefined, url: string): string {
  const who = decided === undefined ? "" : ` by ${clean(decided.by)}${decided.productOwner ? "" : ", who is not a product owner"}`;
  return `That intent was already ${state === "declined" ? "declined" : "accepted"}${who}, on GitHub or here. Nothing was done. ${url}`;
}

/** `login` is the person who submitted it. They are one of the `owners` when they are a product owner who revised someone else's. */
export function submittedTo(owners: readonly string[], login: string, url: string): string {
  const others = owners.filter((owner) => !sameLogin(owner, login));
  const next =
    others.length === 0
      ? "Submitted. It waits for you to decide, in /work."
      : `Submitted to ${joinedNames(others)}. They'll see it the next time they open ${clean(PRODUCT.name)}. If they request changes, you'll see it in /work.`;
  return `${next} Follow it on GitHub: ${url}`;
}
export const submittedToNobody = (url: string): string => `Submitted, but there is no other product owner, so nobody has been asked to look at it. Follow it on GitHub: ${url}`;
export const submittedButNotAsked = (url: string): string => `Submitted, but GitHub wouldn't ask the product owners to look at it. Send them this link yourself: ${url}`;
export const submitAgainRefused = (url: string): string => `GitHub wouldn't ask anyone to look at it again, so nothing was submitted. ${url}`;

export const acceptedWords = (title: string, approved: boolean): string =>
  `Accepted: ${titleWords(title)} is now part of the team's work.${approved ? " Your approval is recorded." : ""}`;
export const STRAYS_REFUSED =
  "It changes more than its own folder, or GitHub hasn't listed what it changes yet, so it was not accepted. Check what it changes on GitHub.";
export const approveRefused = (quoted: string): string => `GitHub wouldn't take your approval${quoted === "" ? "" : `: ${quoted}`}. Nothing was accepted.`;
export const acceptRefused = (status: number, quoted: string, url: string): string =>
  `GitHub refused to take it in (HTTP ${status})${quoted === "" ? "" : `: ${quoted}`}. ${url}`;

export function acceptWaiting(o: { approved: boolean; asked: readonly string[]; noOthers: boolean; url: string }): string {
  const first = o.approved ? "Your approval is recorded, but GitHub still wants more before it can be accepted." : "GitHub wants an approval before it can be accepted.";
  const second =
    o.asked.length > 0
      ? `Asked ${joinedNames(o.asked)} to look at it; it waits for them.`
      : o.noOthers
        ? "There is no other product owner to ask."
        : "GitHub wouldn't ask the other product owners to look at it.";
  return `${first} ${second} ${o.url}`;
}

/**
 * A notice the person has already read on screen, as the agent is told it: said back a second time it is the same news twice.
 * Only for a success; a failure goes to the agent as it is, which has to explain it.
 */
export const readOnScreen = (text: string): string => `The person has read this on screen: ${text} Don't repeat it: one short line at most.`;

export const NO_CHANGES_GIVEN = "Say at least one change, so the person knows what to do. Nothing was sent.";
/**
 * For the agent only: it says what happened and that it is finished, in plain statements, because a hint of something
 * pending gets repeated as if it were. True of its one caller, the `request_changes` action, which confirms on screen first.
 */
export const changesRequested = (author: string, count: number): string =>
  `Sent to GitHub after the person confirmed the list on screen. ${clean(author)} was asked for ${plural(count, "change", "changes")} and will see it in /work. ` +
  "No further step is left for the person; one short line from you is enough.";
export const requestChangesRefused = (quoted: string): string => `GitHub wouldn't take it${quoted === "" ? "" : `: ${quoted}`}. No changes were requested.`;
/** A list of changes as it is written on GitHub. `numberedLines` (`written.ts`) reads them back. */
export const numbered = (changes: readonly string[]): string => changes.map((change, index) => `${index + 1}. ${change}`).join("\n");

export const NO_REASON = "Say why, so the person knows. Nothing was declined.";
export const declinedWords = (url: string): string => `Declined. The reason is left on GitHub: ${url}`;
export const declineNotClosed = (url: string): string => `The reason is left on GitHub, but GitHub wouldn't close the intent, so it is not declined yet. ${url}`;

export const ASK_DRAFT = "A draft has nothing to look at yet. Submit it first.";
export const ASK_NOT_PERSON = "That isn't a GitHub name. Nothing was done.";
export const askAuthor = (login: string): string => `${clean(login)} asked for this intent, so they can't be asked to look at it.`;
export const askStanding = (login: string): string => `${clean(login)} requested changes on this, so submitting it again is what asks them to look. Submit it instead.`;
export const askRefused = (login: string): string => `GitHub wouldn't ask ${clean(login)} to look at it. They may need access to the repo.`;
export const askedWords = (login: string, url: string): string => `Asked ${clean(login)} to look at it. ${url}`;

export const NO_PULL = "That intent hasn't been submitted yet, so nobody is waiting for an answer.";

// ---- /work and the panel ---------------------------------------------------------------------------------------------

export const WORK = "work";
export const WORK_DESCRIPTION = "See what is waiting for you, read an intent and decide on it";
export const PANEL_KIND = "Intent";
export const OPTION_START = "New Intent";
export const OPTION_CLOSE = "Close";
export const IDEA_TITLE = "What's your idea? Say it in a line or two.";
export const NOT_CONNECTED = "No team repo is connected, so there is no work to show. Run /team to connect one.";
export const NOTHING_LISTED = "Nothing is waiting for you and nothing else is open.";
export const COULDNT_SHOW = "That intent couldn't be shown here. Nothing was done.";

export const LABELS: Record<ActionId, string> = {
  accept: "Accept",
  submit: "Submit",
  "request-changes": "Request changes",
  ask: "Ask Agent",
  decline: "Decline",
  revise: "Revise",
  github: "Open on GitHub",
  close: "Close",
};

/** The list's heading: how many wait for the person, how many are otherwise open, and what the 20-line limit left out. */
export function listTitle(o: { waiting: number; active: number; hidden: number; agent: boolean }): string {
  const parts = [o.waiting === 0 ? "Nothing waits for you" : `${plural(o.waiting, "item waits", "items wait")} for you`];
  if (o.active > 0) parts.push(`${o.active} more ${o.active === 1 ? "is" : "are"} open`);
  const lead = `${parts.join(", ")}.`;
  if (o.hidden === 0) return lead;
  return `${lead} ${o.hidden} more ${o.hidden === 1 ? "isn't" : "aren't"} listed${o.agent ? "; ask the agent to find the rest" : ""}.`;
}

export const ACCEPT_TITLE = "Accept this intent?";
export const acceptMessage = (title: string): string => `Accept "${titleWords(title)}"? It becomes part of the team's work.`;
export const DECLINE_REASON_TITLE = "Why are you declining it? The reason is left on GitHub.";
export const DECLINE_TITLE = "Decline this intent?";
export const declineMessage = (title: string, reason: string): string => `Decline "${titleWords(title)}" because: ${reasonToPost(reason)}`;
export const blockedMessage = (title: string): string => `Waiting for you to decide on ${titleWords(title)}`;

/** The last line of an intent shown as plain text. */
export const linkLine = (url: string): string => `Open it on GitHub: ${url}`;

/**
 * What the person is told once the agent has the item. `next` is the button they take it further with after a
 * revision; without one nothing is said of it, because they would look for a button that isn't there.
 */
export function handedOverWords(what: HandedOver, o: { author: string; next?: "submit" | "accept" }): string {
  if (what === "ask") return "Asking the agent about this intent. Nothing is posted to GitHub.";
  if (what === "request-changes") return `Tell the agent what needs to change. It will write the changes up and show you before anything is sent to ${clean(o.author)}.`;
  const revising = "The agent will revise this with you.";
  if (o.next === undefined) return revising;
  return `${revising} Nothing is ${o.next === "submit" ? "submitted" : "accepted"} until you choose ${LABELS[o.next]}.`;
}

// ---- the history -----------------------------------------------------------------------------------------------------

const DID: Record<Did["what"], string> = {
  submitted: "submitted it",
  revised: "revised it",
  "submitted again": "submitted it again",
  "requested changes": "requested changes",
  approved: "approved it",
  commented: "commented",
  dismissed: "left a review that was dismissed later",
  accepted: "accepted it",
  declined: "declined it",
};

/** What someone did, to read on from their name. */
export const didWords = (entry: HistoryEntry): string => (entry.what === "asked to look" ? `asked ${joinedNames(entry.asked)} to take a look` : DID[entry.what]);

export const YOU = "You";
/** The same as a line of its own, under the name. */
export const didLine = (entry: HistoryEntry): string => capital(didWords(entry));
export const requestedLine = (count: number): string => `Requested ${plural(count, "change", "changes")}`;
export const REVISED_AND_SUBMITTED = `${capital(DID.revised)}, then ${DID["submitted again"]}`;

// ---- what changed ----------------------------------------------------------------------------------------------------

export const CHANGE_WORDS: Record<ChangedLine["change"], string> = { removed: "Removed", added: "Added" };
const PART_LABELS: Record<ChangedLine["part"], string> = { title: "Title: ", domain: "Domain: ", fact: "", text: "" };
/** A line that changed, and what it is of when it is not the text. */
export const changedLine = (line: ChangedLine): string => `${PART_LABELS[line.part]}${line.text}`;

export const NOTHING_CHANGED = "It was saved again, but none of its words changed.";
/** How the text now differs from an earlier one, `before`: line by line, or in a sentence. `before` is undefined when GitHub couldn't give it. */
export function changedSince(before: string | undefined, now: string): ChangedLine[] | string {
  if (before === undefined) return "It changed, but the earlier text can't be read.";
  const changes = changesBetween(before, now);
  if (changes === "too much") return "There is too much to compare line by line, so read the whole text.";
  return changes.length === 0 ? NOTHING_CHANGED : changes;
}

// ---- the agent's tool ------------------------------------------------------------------------------------------------

export const NO_SCREEN = "This needs the person's yes on a screen, and there is none here. Nothing was done.";
export const UNKNOWN_ACTION = "There is no such action. Accepting, declining and submitting are done by the person in /work.";
export const STILL_IN_CHAT = "The text is still in the chat, so nothing is lost.";
/** Why something failed, for an answer to text the agent still has. */
export const stillInChat = (why: string): string => `${why} ${STILL_IN_CHAT}`;
export const NEEDS_TEXT = "An intent needs its text. Nothing was saved.";
export const NEEDS_ID = "Say which intent, with its id. Nothing was done.";
export const NEEDS_PERSON = "Say who to ask. Nothing was done.";
export const NOT_READ = "You haven't read that intent's latest text in this session, so nothing was done. Here is how it reads now.";
/** For the agent, when it wanted to send changes on another text than the person last had on screen. */
export const NOT_WHAT_THEY_SAW = "Nothing was sent: the text changed since the person last had it on screen, so they have to see it first.";
export const COULDNT_DO = "That didn't work, and what it did is not known. Look at the item again before trying anything else.";
export const SAID_NO = "The person said no. Nothing was done.";
export const NO_DOMAINS_KEPT = "No registry is connected, so the domains were left out.";
/** With a search's rows: a person says "the spreadsheet one", and more than one intent may fit. Words only; the box before anything is sent stays the last check. */
export const NARROW_FIRST =
  "If it isn't certain which one they mean, say which you found (title, who asked, date) and let them confirm before you write or send anything for it. Open it on their screen only if they want to read it.";

export const SAVE_OVER_TITLE = "Save over someone else's intent?";
export const saveOverMessage = (title: string, author: string): string => `"${titleWords(title)}" was asked for by ${clean(author)}. Save a new version over it?`;

export function unknownDomains(unknown: ReadonlyArray<{ name: string; close: readonly string[] }>): string {
  const named = unknown.map((entry) => `${clean(entry.name)}${entry.close.length === 0 ? "" : ` (close: ${entry.close.map(clean).join(", ")})`}`);
  return `These domains aren't in the team's registry, so nothing was saved: ${named.join("; ")}. Use the registry's names.`;
}

export const requestChangesTitle = (author: string): string => `Request changes from ${clean(author)}?`;
export const requestChangesMessage = (title: string, changes: readonly string[]): string =>
  `This posts the list on GitHub under your name, for "${titleWords(title)}":\n${numbered(changesToPost(changes))}`;

export const lookTitle = (person: Named): string => `Ask ${accountWords(person)} to take a look?`;
/** `comment` is what `askComment` made of the note, so that nothing is posted that wasn't shown. */
export const lookMessage = (title: string, comment: string | undefined): string =>
  `This asks them for a review of "${titleWords(title)}" on GitHub${comment === undefined ? "." : ` and posts this comment under your name:\n${comment}`}`;
export const NO_TEAM_FILE = "The team file can't be read, so there is no telling who is on the team. Nothing was done.";
export const noOneCalled = (person: string, names: readonly string[]): string =>
  `No one on the team goes by "${clean(person)}". The team: ${names.slice(0, 12).map(clean).join(", ")}${names.length > 12 ? `, and ${names.length - 12} more` : ""}. Nothing was done.`;
export const manyCalled = (person: string, logins: readonly string[]): string =>
  `More than one person goes by "${clean(person)}": ${logins.map((login) => `@${clean(login)}`).join(", ")}. Use a GitHub name. Nothing was done.`;

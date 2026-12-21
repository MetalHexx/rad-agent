/**
 * Every sentence a person or the agent reads about work items: ASCII, fixed, never holding a token. Screen words are
 * intent, work item, draft, submit, accept, request changes, needs revision, revise and decline; branch, merge and pull
 * request appear only beside a GitHub link. Text that came from GitHub or a document goes through `text.ts` on its way
 * in, and what the agent reads is wrapped as data.
 */
import { PRODUCT } from "../product.js";
import { changesBetween, type ChangedLine } from "./changes.js";
import type { Did, HistoryEntry } from "./history.js";
import { sameLogin, type ActionId, type HandedOver, type WorkState } from "./state.js";
import { clean, cleanBlock, dataBlock, titleWords, visibleDocument } from "./text.js";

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
const STATE_SHORT: Record<WorkState, string> = { draft: "draft", waiting: "waiting", "needs-revision": "needs revision", accepted: "accepted", declined: "declined" };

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

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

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
  comments: number;
  waitingOn: readonly string[];
  requestedBy?: string;
}

/** The most names a list row spells out. */
const ROW_NAMES = 2;

/** Who a waiting item waits for, to the person looking: any product owner can decide, so for them it is "you". */
const waitingWords = (waitingOn: readonly string[], productOwner: boolean): string => {
  if (productOwner) return "waiting for you";
  return waitingOn.length === 0 ? "waiting for a product owner" : `waiting for ${joinedNames(waitingOn, ROW_NAMES)}`;
};

/**
 * One row of a list, for the person looking: the title, then where it stands, who asked for it and when it last
 * changed. On their own there is no need to say who asked, but there is to say who requested changes.
 */
export function listLabel(item: Listed, viewer: { login: string; productOwner: boolean }, now: Date): string {
  const facts = [item.state === "waiting" ? waitingWords(item.waitingOn, viewer.productOwner) : STATE_SHORT[item.state]];
  if (!sameLogin(item.author, viewer.login)) facts.push(`asked by ${clean(item.author)}`);
  else if (item.requestedBy !== undefined) facts.push(`requested by ${clean(item.requestedBy)}`);
  return `${titleWords(item.title)} (${[...facts, agoWords(item.updated, now)].join(", ")})`;
}

/** The panel's facts line: the state in words, who asked, how long ago and how many comments. */
export function factsLine(item: Listed & { created: string; decided?: Decider }, now: Date): string {
  const state = stateWords(item.state, item.decided);
  const comments = item.comments === 0 ? "no comments" : plural(item.comments, "comment", "comments");
  return `${state.charAt(0).toUpperCase()}${state.slice(1)}. Asked by ${clean(item.author)}, ${agoWords(item.created, now)}. ${comments[0]!.toUpperCase()}${comments.slice(1)}.`;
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

export interface Panel {
  text: string;
  state: WorkState;
  url: string;
  unreadable?: boolean;
  requestedChanges?: { by: string; text: string };
}

export const unreadableWords = (url: string): string => `This intent can't be shown here: its document is missing or too large for GitHub to send. Open it on GitHub: ${url}`;

const CHANGES_NOT_SAID = "They didn't say what to change.";
/** What a request for changes says. One made on GitHub can hold only comments on lines, and then has no text of its own. */
const requestedText = (text: string): string => (text.trim() === "" ? CHANGES_NOT_SAID : text);

/**
 * What the panel shows. An intent that needs revision opens with who requested changes and everything they asked for,
 * then a rule, then the intent, so whoever opens it sees the changes first. Otherwise it is the intent.
 */
export function panelDocument(item: Panel): string {
  if (item.unreadable === true) return unreadableWords(item.url);
  const document = visibleDocument(item.text);
  if (item.state !== "needs-revision" || item.requestedChanges === undefined) return document;
  const { by, text } = item.requestedChanges;
  return `${clean(by)} asked for these changes:\n\n${visibleDocument(requestedText(text))}\n\n----------\n\n${document}`;
}

// ---- GitHub's own text -----------------------------------------------------------------------------------------------

/** The description of the pull request that submitting opens: the document's address, who asked, and how to decide on GitHub. */
export const pullDescription = (o: { asker: string; url: string }): string =>
  `${clean(o.asker)} asked for this intent. The document: ${o.url}\n\nTo decide here on GitHub: approve and merge to accept it, request changes to ask for a revision, or close it to decline it.\n\nSubmitted through ${clean(PRODUCT.name)}.`;

export const startedCommit = (title: string): string => `Start intent: ${titleWords(title)}`;
export const savedCommit = (title: string): string => `Update intent: ${titleWords(title)}`;
export const mergeTitle = (title: string): string => titleWords(title);
export const mergeMessage = (asker: string, accepter: string): string => `Asked by ${clean(asker)}. Accepted by ${clean(accepter)}.`;
export const declineComment = (reason: string): string => `Declined: ${reason}`;
export const askComment = (login: string, note: string): string => `@${clean(login)} ${note}`;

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
export const CHANGED = "That intent changed since you looked at it, so nothing was done. Look at it again.";

// ---- deciding --------------------------------------------------------------------------------------------------------

const ACTION_VERBS: Record<ActionId, string> = {
  accept: "accept",
  submit: "submit",
  "request-changes": "request changes on",
  ask: "ask about",
  decline: "decline",
  revise: "revise",
  github: "open",
  close: "close",
};
export const noLonger = (action: ActionId): string => `You can't ${ACTION_VERBS[action]} this intent any more. Look at it again.`;

export function decidedAlready(state: WorkState, decided: Decider | undefined, url: string): string {
  const who = decided === undefined ? "" : ` by ${clean(decided.by)}${decided.productOwner ? "" : ", who is not a product owner"}`;
  return `That intent was already ${state === "declined" ? "declined" : "accepted"}${who}, on GitHub or here. Nothing was done. ${url}`;
}

export const submittedTo = (owners: readonly string[], url: string): string =>
  `Submitted to ${joinedNames(owners)}. They'll see it the next time they open ${clean(PRODUCT.name)}, and you'll see their answer in /work. Follow it on GitHub: ${url}`;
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

export const NO_CHANGES_GIVEN = "Say at least one change, so the person knows what to do. Nothing was sent.";
export const changesRequested = (author: string, count: number): string => `Asked ${clean(author)} for ${plural(count, "change", "changes")}.`;
export const requestChangesRefused = (quoted: string): string => `GitHub wouldn't take it${quoted === "" ? "" : `: ${quoted}`}. No changes were requested.`;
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
export const CLOSED = "Closed. Nothing was done.";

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
export const declineMessage = (title: string, reason: string): string => `Decline "${titleWords(title)}" because: ${cleanBlock(reason, 500)}`;
export const blockedMessage = (title: string): string => `Waiting for you to decide on ${titleWords(title)}`;

/** The title of the plain-dialog version of the panel: the facts, the document cut short, and the link. */
export function dialogTitle(o: { title: string; facts: string; document: string; url: string }): string {
  const characters = [...o.document];
  const document = characters.length <= 4000 ? o.document : `${characters.slice(0, 4000).join("")}\n...`;
  return `${titleWords(o.title)}\n${o.facts}\n\n${document}\n\n${o.url}`;
}

/** What a session with no screen gets back: the document and the link, nothing decided. */
export const unseenText = (o: { title: string; facts: string; document: string; url: string }): string =>
  `${titleWords(o.title)}\n${o.facts}\n\n${o.document}\n\nOpen it on GitHub: ${o.url}`;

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
  accepted: "accepted it",
  declined: "declined it",
};

/** What someone did, to read on from their name. */
export const didWords = (entry: HistoryEntry): string => (entry.what === "asked to look" ? `asked ${joinedNames(entry.asked)} to take a look` : DID[entry.what]);

// ---- the agent's side ------------------------------------------------------------------------------------------------

/** What the agent reads of one item: the facts as fixed words, and the text, the requested changes, what changed since and the history as data. */
export interface AgentItem {
  id: string;
  title: string;
  author: string;
  state: WorkState;
  intent: { domains: readonly string[] };
  text: string;
  url: string;
  unreadable?: true;
  requestedChanges?: { by: string; text: string };
  revised: boolean;
  before?: string;
  history: readonly HistoryEntry[];
  decided?: Decider;
}

const PART_LABELS: Record<ChangedLine["part"], string> = { title: "Title: ", domain: "Domain: ", fact: "", text: "" };

/** How the text now differs from `before`, the text changes were requested on; undefined when GitHub couldn't give it. */
function changedSince(before: string | undefined, now: string): string {
  if (before === undefined) return "It changed, but the earlier text can't be read.";
  const changes = changesBetween(before, now);
  if (changes === "rewritten") return "The text was rewritten.";
  if (changes.length === 0) return "It was saved again, but nothing it says changed.";
  return changes.map((line) => `${line.change === "removed" ? "Removed" : "Added"}: ${PART_LABELS[line.part]}${line.text}`).join("\n");
}

const oneLineOf = (text: string, max: number): string => cleanBlock(text, max).replace(/\s*\n\s*/g, " / ");

export function itemForAgent(item: AgentItem): string {
  if (item.unreadable === true) return unreadableWords(item.url);
  const domains = item.intent.domains.length === 0 ? "none" : item.intent.domains.map(clean).join(", ");
  const state = stateWords(item.state, item.decided);
  const parts = [`Work item ${clean(item.id)}: ${titleWords(item.title)}. Asked by ${clean(item.author)}. State: ${state}. Domains: ${domains}.`, dataBlock("The intent's text", item.text)];
  if (item.requestedChanges !== undefined) {
    const by = clean(item.requestedChanges.by);
    const since = item.state === "needs-revision" ? "" : ", before it was submitted again";
    parts.push(dataBlock(`The changes ${by} asked for${since}`, cleanBlock(requestedText(item.requestedChanges.text))));
    if (item.revised) parts.push(dataBlock(`What changed since ${by} requested changes`, cleanBlock(changedSince(item.before, item.text))));
  }
  const history = item.history.map((row) => `${clean(row.who)} (${clean(row.at)}) ${didWords(row)}${row.text === undefined ? "" : `: ${oneLineOf(row.text, 600)}`}`);
  parts.push(dataBlock("The history, oldest first", history.length === 0 ? "Nothing yet." : history.join("\n")));
  return parts.join("\n\n");
}

export interface FoundRow {
  id: string;
  title: string;
  who: string;
  date: string;
  state: WorkState;
  domains: readonly string[];
  excerpt?: string;
}

const PAGE_SIZE = 10;

/** A search's answer: how much was looked at, then the rows as data (titles and excerpts come from the documents). */
export function foundWords(found: { items: readonly FoundRow[]; total: number; looked: number; of: number; cut?: boolean }, page: number): string {
  const scope = `Looked at ${found.looked} of ${found.of}${found.looked < found.of ? "; narrow the question to cover the rest" : ""}.${found.cut === true ? " GitHub cut its list of accepted items short, so some may be missing." : ""}`;
  if (found.total === 0) return `Nothing matched. ${scope}`;
  const pages = Math.max(1, Math.ceil(found.total / PAGE_SIZE));
  if (found.items.length === 0) return `${plural(found.total, "item matches", "items match")}, but there is nothing on page ${page}. There are ${plural(pages, "page", "pages")}. ${scope}`;
  const rows = found.items.map(
    (row) =>
      `${clean(row.id)} | ${titleWords(row.title)} | ${clean(row.who)} | ${clean(row.date)} | ${STATE_SHORT[row.state]} | ${row.domains.length === 0 ? "no domains" : row.domains.map(clean).join(", ")}${row.excerpt === undefined ? "" : ` | ${oneLineOf(row.excerpt, 200)}`}`,
  );
  const more = page < pages ? ` Ask for page ${page + 1} to see more.` : "";
  return `${plural(found.total, "item matches", "items match")}; page ${page} of ${pages}. ${scope}${more}\n${dataBlock("The items found: id, title, who asked, date, state, domains", rows.join("\n"))}`;
}

export const NO_SCREEN = "This needs the person's yes on a screen, and there is none here. Nothing was done.";
export const UNKNOWN_ACTION = "There is no such action. Accepting, declining and submitting are done by the person in /work.";
export const STILL_IN_CHAT = "The text is still in the chat, so nothing is lost.";
/** Why something failed, for an answer to text the agent still has. */
export const stillInChat = (why: string): string => `${why} ${STILL_IN_CHAT}`;
export const NEEDS_TEXT = "An intent needs its text. Nothing was saved.";
export const NEEDS_ID = "Say which intent, with its id. Nothing was done.";
export const NEEDS_PERSON = "Say who to ask. Nothing was done.";
export const NOT_READ = "You haven't read that intent's latest text in this session, so nothing was done. Here is how it reads now.";
export const COULDNT_DO = "That didn't work, and what it did is not known. Look at the item again before trying anything else.";
export const SAID_NO = "The person said no. Nothing was done.";
export const NO_DOMAINS_KEPT = "No registry is connected, so the domains were left out.";

export const SAVE_OVER_TITLE = "Save over someone else's intent?";
export const saveOverMessage = (title: string, author: string): string => `"${titleWords(title)}" was asked for by ${clean(author)}. Save a new version over it?`;
export const savedWords = (o: { started: boolean; title: string; id: string; chose: string; note?: string }): string =>
  `${o.started ? "Started" : "Saved"} "${titleWords(o.title)}" as ${clean(o.id)}.${o.note === undefined ? "" : ` ${o.note}`} The person then chose: ${o.chose}`;

export function unknownDomains(unknown: ReadonlyArray<{ name: string; close: readonly string[] }>): string {
  const named = unknown.map((entry) => `${clean(entry.name)}${entry.close.length === 0 ? "" : ` (close: ${entry.close.map(clean).join(", ")})`}`);
  return `These domains aren't in the team's registry, so nothing was saved: ${named.join("; ")}. Use the registry's names.`;
}

export const requestChangesTitle = (author: string): string => `Request changes from ${clean(author)}?`;
export const requestChangesMessage = (title: string, changes: readonly string[]): string =>
  `This posts the list on GitHub under your name, for "${titleWords(title)}":\n${numbered(changes.map((change) => cleanBlock(change, 500).replace(/\s*\n\s*/g, " ")).filter((change) => change !== ""))}`;

export const LOOK_TITLE = "Ask someone to take a look?";
export const lookMessage = (title: string, name: string, login: string, note: string | undefined): string =>
  `Ask ${clean(name)} (@${clean(login)}) to take a look at "${titleWords(title)}"?${note === undefined || note.trim() === "" ? "" : `\nYour note: ${cleanBlock(note, 500)}`}`;
export const NO_TEAM_FILE = "The team file can't be read, so there is no telling who is on the team. Nothing was done.";
export const noOneCalled = (person: string, names: readonly string[]): string =>
  `No one on the team goes by "${clean(person)}". The team: ${names.slice(0, 12).map(clean).join(", ")}${names.length > 12 ? `, and ${names.length - 12} more` : ""}. Nothing was done.`;
export const manyCalled = (person: string, logins: readonly string[]): string =>
  `More than one person goes by "${clean(person)}": ${logins.map((login) => `@${clean(login)}`).join(", ")}. Use a GitHub name. Nothing was done.`;

export const unknownTopic = (topics: readonly string[]): string => `That isn't an instructions topic. The topics are: ${topics.join(", ")}.`;
export const UNKNOWN_LAYER = "The layer is person or team. Nothing was changed.";
export const layerTooLong = (max: number): string => `Instructions can be ${max} characters at most. Nothing was changed.`;

/** The layers of one topic, as the agent reads them: the default is ours, the team's and the person's are data. */
export function layersWords(topic: string, l: { fallback: string; team?: { text: string; replaces: boolean }; person?: string }): string {
  const parts = [`Instructions for ${clean(topic)}.`, `Default:\n${l.fallback}`];
  parts.push(l.team === undefined ? "The team has none." : dataBlock(`The team's, which ${l.team.replaces ? "replace" : "add to"} the default`, l.team.text));
  parts.push(l.person === undefined ? "The person has none." : dataBlock("The person's own", l.person));
  return parts.join("\n\n");
}

export const CHANGE_INSTRUCTIONS_TITLE = "Change the agent's instructions?";
export function changeInstructionsMessage(o: { layer: "person" | "team"; topic: string; before: string | undefined; after: string }): string {
  const where = o.layer === "team" ? "This opens a pull request in the team's repo for the team's instructions" : "This changes your own instructions";
  const shown = (text: string): string => cleanBlock(text, 800);
  return `${where} on ${clean(o.topic)}.\nBefore: ${o.before === undefined ? "none" : shown(o.before)}\nAfter: ${shown(o.after)}`;
}
export const personInstructionsSaved = (topic: string): string => `Saved. Your own instructions on ${clean(topic)} apply from the next time the agent reads them.`;
export const COULDNT_WRITE_INSTRUCTIONS = "Couldn't write your instructions to disk. Nothing was changed.";

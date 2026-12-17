import { isLogin } from "../github/address.js";
import { GitHubError, type GitHubSource } from "../github/client.js";
import { commentOnPull, mergePull, openPull, requestReviews, submitReview, updatePull } from "../github/pulls.js";
import { quoteText } from "../github/text.js";
import { productOwners } from "../team/team-file.js";
import { branchOf, documentUrl, pullUrl } from "./id.js";
import { cleanTitle } from "./intent.js";
import { actionsFor, fetchItem, type ActionId, type ItemDetail } from "./item.js";
import { bestEffort, dropBranch } from "./save.js";
import { sameLogin } from "./state.js";
import {
  ASK_DRAFT,
  ASK_NOT_PERSON,
  CHANGED,
  GONE,
  NO_POINTS,
  NO_PULL,
  NO_REASON,
  STRAYS_REFUSED,
  acceptRefused,
  acceptWaiting,
  acceptedWords,
  approveRefused,
  askAgainRefused,
  askAuthor,
  askComment,
  askRefused,
  askStanding,
  askedWords,
  cleanBlock,
  declineComment,
  declineNotClosed,
  declinedWords,
  decidedAlready,
  mergeMessage,
  mergeTitle,
  noLonger,
  numbered,
  pullDescription,
  putUpNobody,
  putUpNotAsked,
  putUpWaiting,
  sendBackRefused,
  sentBackWords,
} from "./words.js";

export type Outcome = { ok: true; text: string } | { ok: false; text: string; changed?: ItemDetail };

export interface DecideEnv {
  src: GitHubSource;
  sleep: (ms: number) => Promise<void>;
}

const RETRY_MS = 1000;
const MERGE_TRIES = 3;
const STRAY_LOOKS = 3;
const MAX_POINT = 500;

const done = (text: string): Outcome => ({ ok: true, text });
const refuse = (text: string, changed?: ItemDetail): Outcome => ({ ok: false, text, ...(changed !== undefined ? { changed } : {}) });
const quoted = (message: string): string => (message === "" ? "" : quoteText(message, 160));
const settled = (item: ItemDetail): boolean => item.state === "accepted" || item.state === "declined";

/**
 * The item again, for an action. It stops with `changed` when the document is another blob than the one the person
 * read, and with words when the action is no longer offered (a lost role, a decision someone else made). A new head
 * with the same blob is fine: the new head is the one the action pins.
 */
async function look(read: ItemDetail, o: DecideEnv, action: ActionId): Promise<{ item: ItemDetail } | { stop: Outcome }> {
  const item = await fetchItem(o.src, read.id);
  if (item === undefined) return { stop: refuse(GONE) };
  if (item.blob !== read.blob) return { stop: refuse(CHANGED, item) };
  if (!actionsFor(item).includes(action)) return { stop: refuse(settled(item) ? decidedAlready(item.state, item.decided, item.url) : noLonger(action)) };
  return { item };
}

/** After GitHub refused a write: if the head or the document moved meanwhile, that is the answer; else `text`. */
async function movedOr(item: ItemDetail, o: DecideEnv, text: string): Promise<Outcome> {
  const now = await fetchItem(o.src, item.id);
  return now !== undefined && (now.head !== item.head || now.blob !== item.blob) ? refuse(CHANGED, now) : refuse(text);
}

function ownersExcept(item: ItemDetail, except: readonly string[]): string[] {
  if (item.team.file.kind !== "ok") return [];
  const seen = new Set(except.map((login) => login.toLowerCase()));
  const logins: string[] = [];
  for (const member of productOwners(item.team.file.team)) {
    if (seen.has(member.github.toLowerCase())) continue;
    seen.add(member.github.toLowerCase());
    logins.push(member.github);
  }
  return logins;
}

/** The logins GitHub took; a failure to ask is no one asked, because what came before must stand. */
async function askAll(src: GitHubSource, number: number, logins: string[]): Promise<string[]> {
  let asked: string[] = [];
  await bestEffort(async () => {
    asked = await requestReviews(src, number, logins);
  });
  return asked;
}

async function openFor(item: ItemDetail, src: GitHubSource): Promise<number> {
  return openPull(src, {
    title: cleanTitle(item.intent.title),
    body: pullDescription({ asker: item.author, url: documentUrl(item.team.repo, branchOf(item.id), item.id) }),
    head: branchOf(item.id),
    base: item.team.mainBranch,
  });
}

/**
 * Puts a draft up for review: opens its pull request and asks every product owner but the author. For an intent that
 * was sent back and then revised it asks again: the owners, always including whoever sent it back.
 */
export async function putUp(read: ItemDetail, o: DecideEnv): Promise<Outcome> {
  const checked = await look(read, o, "put-up");
  if ("stop" in checked) return checked.stop;
  const { item } = checked;
  if (item.pull === undefined) {
    const number = await openFor(item, o.src);
    const owners = ownersExcept(item, [item.author]);
    const url = pullUrl(item.team.repo, number);
    if (owners.length === 0) return done(putUpNobody(url));
    const asked = await askAll(o.src, number, owners);
    return done(asked.length === 0 ? putUpNotAsked(url) : putUpWaiting(asked, url));
  }
  const owners = ownersExcept(item, [item.author]);
  const sender = item.sentBack?.by;
  if (sender !== undefined && !sameLogin(sender, item.author) && !owners.some((login) => sameLogin(login, sender))) owners.push(sender);
  const asked = await askAll(o.src, item.pull, owners);
  return asked.length === 0 ? refuse(askAgainRefused(item.url)) : done(putUpWaiting(asked, item.url));
}

/**
 * Accepts: a draft gets its pull request first and is looked at again, because until there is one nobody has seen
 * which files the branch changes. Nothing is merged unless the pull request is proven to touch only the item's folder
 * on the head it pins (a new one can list no files for a moment: look again up to three times, then refuse). Approves
 * first when GitHub wants an approval and the person isn't the author; a 405 is tried three times; if GitHub still
 * wants an approval, the other product owners are asked, since that request is how they hear about it.
 */
export async function accept(read: ItemDetail, o: DecideEnv): Promise<Outcome> {
  const first = await look(read, o, "accept");
  if ("stop" in first) return first.stop;
  let item = first.item;
  if (item.pull === undefined) {
    await openFor(item, o.src);
    const again = await look(read, o, "accept");
    if ("stop" in again) return again.stop;
    item = again.item;
  }
  for (let looks = 0; item.strays; looks += 1) {
    if (looks === STRAY_LOOKS) return refuse(STRAYS_REFUSED);
    await o.sleep(RETRY_MS);
    const again = await look(read, o, "accept");
    if ("stop" in again) return again.stop;
    item = again.item;
  }
  const { pull, head } = item;
  if (pull === undefined || head === undefined) return refuse(STRAYS_REFUSED);

  const person = item.team.login;
  const asker = item.intent.askedBy ?? item.author;
  let approved = false;
  if (item.needsApproval && !sameLogin(person, item.author)) {
    const review = await submitReview(o.src, pull, { event: "APPROVE", commit: head });
    if (!review.ok) return movedOr(item, o, approveRefused(quoted(review.message)));
    approved = true;
  }

  const words = item.mergeMethod === "rebase" ? undefined : { title: mergeTitle(item.intent.title), message: mergeMessage(asker, person) };
  let result = await mergePull(o.src, pull, item.mergeMethod, head, words);
  for (let attempt = 1; !result.ok && result.status === 405 && attempt < MERGE_TRIES; attempt += 1) {
    await o.sleep(RETRY_MS);
    result = await mergePull(o.src, pull, item.mergeMethod, head, words);
  }
  if (!result.ok) {
    if (result.status === 409) return refuse(CHANGED, await fetchItem(o.src, item.id));
    if (result.status !== 405) return refuse(acceptRefused(result.status, quoted(result.message), item.url));
    const now = await fetchItem(o.src, item.id);
    if (now === undefined || !now.needsApproval) return refuse(acceptRefused(result.status, quoted(result.message), item.url));
    const others = ownersExcept(item, [item.author, person]);
    const asked = others.length === 0 ? [] : await askAll(o.src, pull, others);
    return refuse(acceptWaiting({ approved, asked, noOthers: others.length === 0, url: item.url }));
  }

  await dropBranch(o.src, branchOf(item.id));
  await bestEffort(() =>
    updatePull(o.src, pull, { body: pullDescription({ asker, url: documentUrl(item.team.repo, item.team.mainBranch, item.id) }) }),
  );
  return done(acceptedWords(item.intent.title, approved));
}

/** Sends back with a request for changes pinned to the head, the points as a numbered list. At least one point is needed. */
export async function sendBack(read: ItemDetail, points: string[], o: DecideEnv): Promise<Outcome> {
  const kept = points.map((point) => cleanBlock(point, MAX_POINT).replace(/\s*\n\s*/g, " ")).filter((point) => point !== "");
  if (kept.length === 0) return refuse(NO_POINTS);
  const checked = await look(read, o, "send-back");
  if ("stop" in checked) return checked.stop;
  const { item } = checked;
  if (item.pull === undefined || item.head === undefined) return refuse(NO_PULL);
  const review = await submitReview(o.src, item.pull, { event: "REQUEST_CHANGES", body: numbered(kept), commit: item.head });
  if (!review.ok) return movedOr(item, o, sendBackRefused(quoted(review.message)));
  return done(sentBackWords(item.author, kept.length));
}

/** Declines with a reason: a comment `Declined: <reason>`, then closing, then removing the branch (which may fail without harm). */
export async function decline(read: ItemDetail, reason: string, o: DecideEnv): Promise<Outcome> {
  const why = cleanBlock(reason, 1000);
  if (why === "") return refuse(NO_REASON);
  const checked = await look(read, o, "decline");
  if ("stop" in checked) return checked.stop;
  const { item } = checked;
  if (item.pull === undefined) return refuse(NO_PULL);
  await commentOnPull(o.src, item.pull, declineComment(why));
  try {
    await updatePull(o.src, item.pull, { state: "closed" });
  } catch (error) {
    if (error instanceof GitHubError) return refuse(declineNotClosed(item.url));
    throw error;
  }
  await dropBranch(o.src, branchOf(item.id));
  return done(declinedWords(item.url));
}

/**
 * Asks someone to look at an open item. Not one of the panel's actions, so it has its own rule: the item must be
 * waiting or sent back, the person can't be its author, and a product owner whose request for changes still stands
 * is told to put it up again instead. It does not check the blob: asking is harmless on a newer text.
 */
export async function askToLook(read: ItemDetail, login: string, note: string | undefined, o: DecideEnv): Promise<Outcome> {
  const who = login.trim().replace(/^@/, "");
  if (!isLogin(who)) return refuse(ASK_NOT_PERSON);
  const item = await fetchItem(o.src, read.id);
  if (item === undefined) return refuse(GONE);
  if (item.state === "draft") return refuse(ASK_DRAFT);
  if (settled(item)) return refuse(decidedAlready(item.state, item.decided, item.url));
  if (item.pull === undefined) return refuse(NO_PULL);
  if (sameLogin(who, item.author)) return refuse(askAuthor(who));
  if (item.state === "sent-back" && item.team.file.kind === "ok") {
    const verdict = [...item.trail].reverse().find((row) => sameLogin(row.who, who) && (row.what === "sent back" || row.what === "approved"));
    if (verdict?.what === "sent back" && productOwners(item.team.file.team).some((member) => sameLogin(member.github, who))) return refuse(askStanding(who));
  }
  const asked = await requestReviews(o.src, item.pull, [who]);
  if (asked.length === 0) return refuse(askRefused(who));
  const text = note === undefined ? "" : cleanBlock(note, 1000);
  if (text !== "") await commentOnPull(o.src, item.pull, askComment(who, text));
  return done(askedWords(who, item.url));
}

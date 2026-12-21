import { isLogin, sameLogin } from "../github/address.js";
import { GitHubError, bestEffort, type GitHubSource } from "../github/client.js";
import { commentOnPull, dropBranch, mergePull, openPull, requestReviews, submitReview, updatePull } from "../github/pulls.js";
import { quoteText } from "../github/text.js";
import { branchOf, documentUrl, pullUrl } from "./id.js";
import { cleanTitle } from "./intent.js";
import { actionsFor, fetchItem, type ItemDetail } from "./item.js";
import { ownersExcept, type Decision } from "./state.js";
import {
  ASK_DRAFT,
  ASK_NOT_PERSON,
  GONE,
  NO_CHANGES_GIVEN,
  NO_PULL,
  NO_REASON,
  STRAYS_REFUSED,
  acceptRefused,
  acceptWaiting,
  acceptedWords,
  approveRefused,
  askAuthor,
  askComment,
  askRefused,
  askStanding,
  askedWords,
  changedMeanwhile,
  changesToPost,
  changesRequested,
  declineComment,
  declineNotClosed,
  declinedWords,
  decidedAlready,
  mergeMessage,
  mergeTitle,
  noLonger,
  numbered,
  pullDescription,
  reasonToPost,
  requestChangesRefused,
  savedMeanwhile,
  submitAgainRefused,
  submittedButNotAsked,
  submittedTo,
  submittedToNobody,
} from "./words.js";

/** `changed` is the item as it is now, when the refusal is that it is no longer what the person read. */
export type Outcome = { ok: true; text: string } | { ok: false; text: string; changed?: ItemDetail };

export interface DecideEnv {
  src: GitHubSource;
  sleep: (ms: number) => Promise<void>;
}

const RETRY_MS = 1000;
const MERGE_TRIES = 3;
const STRAY_LOOKS = 3;

const done = (text: string): Outcome => ({ ok: true, text });
const refuse = (text: string, changed?: ItemDetail): Outcome => ({ ok: false, text, ...(changed !== undefined ? { changed } : {}) });
const quoted = (message: string): string => (message === "" ? "" : quoteText(message, 160));
type Seen = Pick<ItemDetail, "blob" | "head" | "otherFiles">;
/**
 * Whether what the person saw is still what there is. Of other files only the names are known here, so where there are
 * any it has to be the same commit. A draft's are only known once it has a pull request.
 */
export const sameAs = (read: Seen, now: Seen): boolean =>
  read.blob === now.blob && read.otherFiles.join("\n") === now.otherFiles.join("\n") && (now.otherFiles.length === 0 || read.head === now.head);
/** Not done, because the item is not what the person saw any more. It comes along as it is now, also when only the commit is another one. */
const refuseChanged = (action: Decision, read: ItemDetail, now: ItemDetail | undefined): Outcome =>
  now === undefined ? refuse(GONE) : refuse(sameAs(read, now) ? savedMeanwhile(action) : changedMeanwhile(action), now);
const settled = (item: ItemDetail): boolean => item.state === "accepted" || item.state === "declined";

/**
 * The item again, for an action. It stops with `changed` when the document is another blob than the one the person
 * read, or other files come with it than they were shown, and with words when the action is no longer offered (a lost role, a decision someone else made). A new head
 * with the same blob is fine: the new head is the one the action pins.
 */
async function look(read: ItemDetail, o: DecideEnv, action: Decision): Promise<{ item: ItemDetail } | { stop: Outcome }> {
  const item = await fetchItem(o.src, read.id);
  if (item === undefined) return { stop: refuse(GONE) };
  if (!sameAs(read, item)) return { stop: refuseChanged(action, read, item) };
  if (!actionsFor(item).includes(action)) return { stop: refuse(settled(item) ? decidedAlready(item.state, item.decided, item.url) : noLonger(action)) };
  return { item };
}

/** After GitHub refused a write: if the head or the document moved meanwhile, that is the answer; else `text`. */
async function movedOr(item: ItemDetail, o: DecideEnv, action: Decision, text: string): Promise<Outcome> {
  const now = await fetchItem(o.src, item.id);
  return now !== undefined && (now.head !== item.head || !sameAs(item, now)) ? refuseChanged(action, item, now) : refuse(text);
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
 * Submits a draft for review: opens its pull request and asks every product owner but the author. For an intent that
 * was revised after a request for changes it asks them all again, whoever requested them among them.
 */
export async function submit(read: ItemDetail, o: DecideEnv): Promise<Outcome> {
  const checked = await look(read, o, "submit");
  if ("stop" in checked) return checked.stop;
  const { item } = checked;
  if (item.pull === undefined) {
    const number = await openFor(item, o.src);
    const owners = ownersExcept(item.team, [item.author]);
    const url = pullUrl(item.team.repo, number);
    if (owners.length === 0) return done(submittedToNobody(url));
    const asked = await askAll(o.src, number, owners);
    return done(asked.length === 0 ? submittedButNotAsked(url) : submittedTo(asked, item.team.login, url));
  }
  const asked = await askAll(o.src, item.pull, ownersExcept(item.team, [item.author]));
  return asked.length === 0 ? refuse(submitAgainRefused(item.url)) : done(submittedTo(asked, item.team.login, item.url));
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
    if (!review.ok) return movedOr(item, o, "accept", approveRefused(quoted(review.message)));
    approved = true;
  }

  const words = item.mergeMethod === "rebase" ? undefined : { title: mergeTitle(item.intent.title), message: mergeMessage(asker, person) };
  let result = await mergePull(o.src, pull, item.mergeMethod, head, words);
  for (let attempt = 1; !result.ok && result.status === 405 && attempt < MERGE_TRIES; attempt += 1) {
    await o.sleep(RETRY_MS);
    result = await mergePull(o.src, pull, item.mergeMethod, head, words);
  }
  if (!result.ok) {
    if (result.status === 409) return refuseChanged("accept", item, await fetchItem(o.src, item.id));
    if (result.status !== 405) return refuse(acceptRefused(result.status, quoted(result.message), item.url));
    const now = await fetchItem(o.src, item.id);
    if (now === undefined || !now.needsApproval) return refuse(acceptRefused(result.status, quoted(result.message), item.url));
    const others = ownersExcept(item.team, [item.author, person]);
    const asked = others.length === 0 ? [] : await askAll(o.src, pull, others);
    return refuse(acceptWaiting({ approved, asked, noOthers: others.length === 0, url: item.url }));
  }

  await dropBranch(o.src, branchOf(item.id));
  await bestEffort(() =>
    updatePull(o.src, pull, { body: pullDescription({ asker, url: documentUrl(item.team.repo, item.team.mainBranch, item.id) }) }),
  );
  return done(acceptedWords(item.intent.title, approved));
}

/** Requests changes with a review pinned to the head, the changes as a numbered list. At least one is needed. */
export async function requestChanges(read: ItemDetail, changes: string[], o: DecideEnv): Promise<Outcome> {
  const kept = changesToPost(changes);
  if (kept.length === 0) return refuse(NO_CHANGES_GIVEN);
  const checked = await look(read, o, "request-changes");
  if ("stop" in checked) return checked.stop;
  const { item } = checked;
  if (item.pull === undefined || item.head === undefined) return refuse(NO_PULL);
  const review = await submitReview(o.src, item.pull, { event: "REQUEST_CHANGES", body: numbered(kept), commit: item.head });
  if (!review.ok) return movedOr(item, o, "request-changes", requestChangesRefused(quoted(review.message)));
  return done(changesRequested(item.author, kept.length));
}

/** Declines with a reason: a comment `Declined: <reason>`, then closing, then removing the branch (which may fail without harm). */
export async function decline(read: ItemDetail, reason: string, o: DecideEnv): Promise<Outcome> {
  const why = reasonToPost(reason);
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
 * waiting or need revision, the person can't be its author, and a product owner whose request for changes still
 * stands isn't asked, because submitting it again is what asks them. It does not check the blob: asking is harmless on
 * a newer text.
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
  if (item.standing.some((login) => sameLogin(login, who))) return refuse(askStanding(who));
  const asked = await requestReviews(o.src, item.pull, [who]);
  if (asked.length === 0) return refuse(askRefused(who));
  const comment = askComment(who, note);
  if (comment !== undefined) await commentOnPull(o.src, item.pull, comment);
  return done(askedWords(who, item.url));
}

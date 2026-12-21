import { sameLogin } from "../github/address.js";
import { COMMIT, type GitHubSource } from "../github/client.js";
import { listTree } from "../github/files.js";
import { sanitizeText } from "../github/text.js";
import { fetchBoard } from "./board.js";
import { branchOf, documentPathOf, idOfTreePath, isDay, parseId } from "./id.js";
import { readIntent } from "./intent.js";
import { fetchClosedPage, fetchTexts, type TextAt } from "./queries.js";
import { itemOf, stateOf, type WorkState } from "./state.js";
import { titleWords } from "./text.js";
import { SOMEONE } from "./words.js";

export interface FindInput {
  /** Every word must appear in the title or the text, whatever the case. */
  words?: string;
  /** A GitHub name: who asked. */
  person?: string;
  /** Days, `yyyy-mm-dd`, both included; a value that is not a day is ignored. */
  from?: string;
  to?: string;
  domain?: string;
  state?: WorkState;
  /** From 1. */
  page?: number;
}

export interface FoundItem {
  id: string;
  title: string;
  who: string;
  date: string;
  state: WorkState;
  domains: string[];
  /** Where the words were found in the text, when they were asked for. */
  excerpt?: string;
}

export interface Found {
  items: FoundItem[];
  /** How many of the ones looked at match. */
  total: number;
  /** How many were looked at... */
  looked: number;
  /** ...out of how many there are (open ones beyond the board's limit included; closed ones beyond five pages are not known). */
  of: number;
  /** GitHub cut the list of accepted items short, so some may be missing from all of the above. */
  cut: boolean;
}

const PER_PAGE = 10;
const READS_PER_QUESTION = 300;
const CLOSED_PAGES = 5;
const KEPT_TEXTS = 600;
const EXCERPT_BEFORE = 50;
const EXCERPT_LENGTH = 160;

interface Candidate {
  id: string;
  state: WorkState;
  /** Known without reading the text: the pull request's author, or the draft's. */
  who?: string;
  title?: string;
  at: TextAt;
  /** The blob, when the main branch's tree gave it. */
  blob?: string;
}

interface Read {
  title: string;
  who: string;
  domains: string[];
  excerpt?: string;
  matches: boolean;
}

// What the rule says of an item found only on main, or only as a closed pull request: no reviewer decides either.
const nobody = (): boolean => false;
const ON_MAIN = stateOf({ onMain: true }, nobody);
const TURNED_DOWN = stateOf({ onMain: false, pull: { state: "CLOSED", requested: [], asks: [], reviews: [] } }, nobody);

const dayOfId = (id: string): string => parseId(id)!.day;
const newestFirst = (a: Candidate, b: Candidate): number => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

function excerptOf(text: string, terms: string[]): string | undefined {
  const lower = text.toLowerCase();
  const at = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) return undefined;
  const from = Math.max(0, at - EXCERPT_BEFORE);
  return sanitizeText(text.slice(from, from + EXCERPT_LENGTH), EXCERPT_LENGTH);
}

/**
 * A search over every work item, in memory per finder. It gathers ids from the board, the main branch's `work` tree
 * (by its tree id, so GraphQL's 1,000-entry limit never applies) and closed pull requests (five pages of 100 at
 * most; a declined search reads the tree too, so an item accepted after it was turned down is not listed as declined),
 * filters first on what costs nothing (the date in the id, the state from where the id was found, and for
 * open, draft and declined ones the person: the pull request's author), then reads texts newest first, 50 to a
 * request and 300 to a question at most, to check what only the text says (who asked an accepted one, the words and
 * the domain). It shows ten to a page and says how many it looked at out of how many there are. Texts are kept
 * by blob id only, and the tree's file list by tree id.
 */
export function createFinder(): (src: GitHubSource, input: FindInput) => Promise<Found> {
  const texts = new Map<string, string>();
  let tree: { oid: string; files: Array<{ id: string; blob: string }>; cut: boolean } | undefined;

  const keep = (oid: string, text: string): void => {
    texts.delete(oid);
    texts.set(oid, text);
    if (texts.size > KEPT_TEXTS) texts.delete(texts.keys().next().value!);
  };

  /** The text of each candidate, from memory by blob id or from GitHub, in the order asked. */
  async function read(src: GitHubSource, list: Candidate[]): Promise<Array<string | undefined>> {
    const out: Array<string | undefined> = list.map((candidate) => (candidate.blob === undefined ? undefined : texts.get(candidate.blob)));
    const missing = list.map((_c, index) => index).filter((index) => out[index] === undefined);
    const fetched = await fetchTexts(src, missing.map((index) => list[index]!.at));
    missing.forEach((index, n) => {
      const got = fetched.texts[n];
      if (got?.kind !== "text") return;
      keep(got.oid, got.text);
      out[index] = got.text;
    });
    return out;
  }

  async function gather(src: GitHubSource, input: FindInput): Promise<{ list: Map<string, Candidate>; unseen: number; cut: boolean }> {
    const list = new Map<string, Candidate>();
    const board = await fetchBoard(src);
    let cut = false;
    for (const item of [...board.waitingForMe, ...board.active]) {
      list.set(item.id, { id: item.id, state: item.state, who: item.author, title: item.title, at: { at: branchOf(item.id), path: documentPathOf(item.id) } });
    }
    // A declined search needs the main branch too: a turned-down item whose document got there later was accepted,
    // and being listed from main first keeps its closed pull request from listing it again.
    if (input.state === undefined || input.state === "accepted" || input.state === "declined") {
      const { work } = await fetchTexts(src, [], { work: true });
      if (work !== undefined) {
        if (tree?.oid !== work) {
          const listed = await listTree(src, work);
          tree = { oid: work, files: listed.files.flatMap((file) => { const id = idOfTreePath(file.path); return id === undefined ? [] : [{ id, blob: file.sha }]; }), cut: listed.truncated };
        }
        cut = tree.cut && input.state !== "declined";
        for (const file of tree.files) if (!list.has(file.id)) list.set(file.id, { id: file.id, state: ON_MAIN, at: { at: "HEAD", path: documentPathOf(file.id) }, blob: file.blob });
      }
    }
    if (input.state === undefined || input.state === "declined") {
      let cursor: string | undefined;
      for (let page = 0; page < CLOSED_PAGES; page += 1) {
        const closed = await fetchClosedPage(src, cursor);
        for (const pull of closed.pulls) {
          const id = itemOf(pull, board.team.mainBranch);
          if (id === undefined || list.has(id)) continue;
          list.set(id, { id, state: TURNED_DOWN, who: pull.author ?? SOMEONE, title: titleWords(pull.title), at: { at: COMMIT.test(pull.headOid) ? pull.headOid : "HEAD", path: documentPathOf(id) } });
        }
        cursor = closed.next;
        if (cursor === undefined) break;
      }
    }
    return { list, unseen: board.more, cut };
  }

  return async (src, input) => {
    const { list, unseen, cut } = await gather(src, input);
    const day = (value: string | undefined): string | undefined => (value !== undefined && isDay(value.trim()) ? value.trim() : undefined);
    const [from, to] = [day(input.from), day(input.to)];
    const person = input.person?.trim().replace(/^@/, "") || undefined;
    const domain = input.domain?.trim().toLowerCase() || undefined;
    const terms = (input.words ?? "").toLowerCase().split(/\s+/).filter((term) => term !== "");
    const wantsText = terms.length > 0 || domain !== undefined;

    const cheap = [...list.values()].filter((candidate) => {
      const date = dayOfId(candidate.id);
      if ((from !== undefined && date < from) || (to !== undefined && date > to)) return false;
      if (input.state !== undefined && candidate.state !== input.state) return false;
      return person === undefined || candidate.who === undefined || sameLogin(candidate.who, person);
    });
    const needsText = (candidate: Candidate): boolean => wantsText || (person !== undefined && candidate.who === undefined);
    const toRead = cheap.filter(needsText).sort(newestFirst).slice(0, READS_PER_QUESTION);
    const looked = cheap.length - cheap.filter(needsText).length + toRead.length;

    const checked = new Map<string, Read>();
    const examine = (candidate: Candidate, text: string | undefined): Read => {
      const intent = text === undefined ? undefined : readIntent(text);
      const title = intent === undefined ? (candidate.title ?? titleWords(candidate.id.slice(11).replace(/-/g, " "))) : titleWords(intent.title);
      const who = candidate.who ?? intent?.askedBy ?? SOMEONE;
      const domains = intent?.domains ?? [];
      const askedRight = person === undefined || candidate.who !== undefined || (intent?.askedBy !== undefined && sameLogin(intent.askedBy, person));
      const whole = `${intent?.title ?? ""}\n${text ?? ""}`.toLowerCase();
      const wordsRight = terms.every((term) => whole.includes(term));
      const domainRight = domain === undefined || domains.some((entry) => entry.toLowerCase() === domain);
      const excerpt = terms.length > 0 && text !== undefined ? excerptOf(intent?.body ?? text, terms) : undefined;
      return { title, who, domains, ...(excerpt !== undefined ? { excerpt } : {}), matches: text !== undefined && askedRight && wordsRight && domainRight };
    };
    const got = await read(src, toRead);
    toRead.forEach((candidate, index) => checked.set(candidate.id, examine(candidate, got[index])));

    const matching = cheap.filter((candidate) => (needsText(candidate) ? (checked.get(candidate.id)?.matches ?? false) : true)).sort(newestFirst);
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const shown = matching.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    const unread = shown.filter((candidate) => !checked.has(candidate.id));
    const more = await read(src, unread.slice(0, Math.max(0, READS_PER_QUESTION - toRead.length)));
    unread.forEach((candidate, index) => checked.set(candidate.id, examine(candidate, more[index])));

    return {
      items: shown.map((candidate) => {
        const found = checked.get(candidate.id)!;
        return {
          id: candidate.id,
          title: found.title,
          who: found.who,
          date: dayOfId(candidate.id),
          state: candidate.state,
          domains: found.domains,
          ...(found.excerpt !== undefined ? { excerpt: found.excerpt } : {}),
        };
      }),
      total: matching.length,
      looked,
      of: cheap.length + unseen,
      cut,
    };
  };
}

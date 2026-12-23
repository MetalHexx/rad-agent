/**
 * What is put together for the agent to read, from the sentences in `words.ts`: one item whole, a search's answer, the
 * layers of its instructions, and how it went once an intent was on screen. What people wrote goes in as data.
 */
import { clean } from "../github/text.js";
import type { ChangedLine } from "./changes.js";
import type { HistoryEntry } from "./history.js";
import type { HandedOver, WorkState } from "./state.js";
import { cleanBlock, dataBlock, titleWords } from "./text.js";
import { CHANGE_WORDS, LABELS, NARROW_FIRST, STATE_SHORT, changedLine, changedSince, didWords, plural, readOnScreen, requestedText, stateWords, unreadableWords, type Decider } from "./words.js";

/** What the agent reads of one item: the facts as fixed words, and the text, the requested changes (the newest first), what changed since and the history as data. */
export interface AgentItem {
  id: string;
  author: string;
  state: WorkState;
  text: string;
  url: string;
  unreadable?: true;
  requested: ReadonlyArray<{ by: string; text: string }>;
  revised: boolean;
  before?: string;
  history: readonly HistoryEntry[];
  decided?: Decider;
}

const changedForAgent = (changed: ChangedLine[] | string): string => (typeof changed === "string" ? changed : changed.map((line) => `${CHANGE_WORDS[line.change]}: ${changedLine(line)}`).join("\n"));

/** The most characters of what someone wrote along the way. The changes that were asked for last are given whole besides. */
const MAX_WRITTEN = 2000;
const CUT = "... (cut here; the rest is on GitHub)";

const oneLineOf = (text: string, max: number, cut?: string): string => cleanBlock(text, max, cut).replace(/\s*\n\s*/g, " / ");

export function itemForAgent(item: AgentItem): string {
  if (item.unreadable === true) return unreadableWords(item.url);
  // The title and the domains are someone's own words too, and the text has them at its top: they are said only there.
  const parts = [`Work item ${clean(item.id)}. Asked by ${clean(item.author)}. State: ${stateWords(item.state, item.decided)}.`, dataBlock("The intent's document", item.text)];
  const since = item.state === "needs-revision" ? "" : ", before it was submitted again";
  for (const request of item.requested) parts.push(dataBlock(`The changes ${clean(request.by)} asked for${since}`, cleanBlock(requestedText(request.text))));
  const [latest] = item.requested;
  if (latest !== undefined && item.revised) parts.push(dataBlock(`What changed since ${clean(latest.by)} requested changes`, cleanBlock(changedForAgent(changedSince(item.before, item.text)))));
  const history = item.history.map((row) => `${clean(row.who)} (${clean(row.at)}) ${didWords(row)}${row.text === undefined ? "" : `: ${oneLineOf(row.text, MAX_WRITTEN, CUT)}`}`);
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
  return `${plural(found.total, "item matches", "items match")}; page ${page} of ${pages}. ${scope}${more} ${NARROW_FIRST}\n${dataBlock("The items found: id, title, who asked, date, state, domains", rows.join("\n"))}`;
}

/** How it went once an intent was put in front of the person. */
export type Opened =
  | { kind: "closed" }
  /** The agent has it now, with a message of its own that says what to do. */
  | { kind: "handed over"; action: HandedOver }
  /** `text` is what the person was told: of what they chose, or of why it, or showing the intent at all, didn't work. */
  | { kind: "done" | "not done"; text: string }
  /** There is no screen. `text` is what it would have shown. */
  | { kind: "unseen"; text: string };

const CLOSED = "The person closed the panel. No decision was made.";

export function openedForAgent(opened: Opened): string {
  switch (opened.kind) {
    case "closed":
      return CLOSED;
    case "handed over":
      return `The person chose ${LABELS[opened.action]}. The next message says what to do; say nothing until then.`;
    case "unseen":
      return dataBlock("There is no screen here, so the person hasn't seen this", opened.text);
    case "done":
      return readOnScreen(opened.text);
    case "not done":
      return opened.text;
  }
}

/** The same after a save, which stands whatever came of it: an answer that only says nothing was done gets it saved again. */
export function savedForAgent(o: { started: boolean; title: string; id: string; notes?: readonly string[] }, opened: Opened): string {
  const saved = `${o.started ? "Started" : "Saved"} "${titleWords(o.title)}" as ${clean(o.id)}.${(o.notes ?? []).map((note) => ` ${note}`).join("")}`;
  switch (opened.kind) {
    case "closed":
      return `${saved} ${CLOSED} It's in /work. Don't save it again.`;
    case "not done":
      return `${saved} Don't save it again. What came after that didn't work: ${opened.text}`;
    default:
      return `${saved} ${openedForAgent(opened)}`;
  }
}

/** The layers of one topic, as the agent reads them: the default is ours, the team's and the person's are data. */
export function layersWords(topic: string, l: { fallback: string; team?: { text: string; replaces: boolean }; person?: string }): string {
  const parts = [`Instructions for ${clean(topic)}.`, `Default:\n${l.fallback}`];
  parts.push(l.team === undefined ? "The team has none." : dataBlock(`The team's, which ${l.team.replaces ? "replace" : "add to"} the default`, l.team.text));
  parts.push(l.person === undefined ? "The person has none." : dataBlock("The person's own", l.person));
  return parts.join("\n\n");
}

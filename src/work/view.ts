/**
 * What the panel shows of an intent, for the person looking: its fields, what was asked for and changed, its text and
 * its history. Everything the agent can read in the document, the person sees here, whether a field says it or not. The
 * words are in `words.ts`, and text from GitHub is cleaned here (`text.ts`), because the panel draws what it is given.
 */
import { sameLogin } from "../github/address.js";
import type { Block, Field, Line, Message, PanelContent, Tone } from "../tui-components/panel/index.js";
import type { ChangedLine } from "./changes.js";
import { partsOf, type Entry, type Fact } from "./facts.js";
import { KNOWN } from "./intent.js";
import type { ItemDetail } from "./item.js";
import type { WorkState } from "./state.js";
import { visibleDocument } from "./text.js";
import { historyBlocks } from "./view-history.js";
import * as words from "./words.js";
import { asWritten, movedIn, numberedLines } from "./written.js";

/** How many of a team's own entries make a field, and how long the name and the value of one can be. The rest is shown as written, where it scrolls. */
const MAX_OWN = 12;
const MAX_LABEL = 40;
const MAX_VALUE = 200;

const OUR_LABELS: ReadonlySet<string> = new Set(Object.values(words.FIELDS).map((label) => label.toLowerCase()));

const TONES: Record<Exclude<WorkState, "waiting">, Tone> = { draft: "quiet", "needs-revision": "warn", accepted: "good", declined: "quiet" };

const startedOn = (item: ItemDetail): string => item.intent.date ?? item.created.slice(0, 10);

function ourFields(item: ItemDetail, now: Date): Field[] {
  const { FIELDS } = words;
  const { login, productOwner } = item.team;
  const { state, decided } = item;
  const { domains } = item.intent;
  const tone = state === "waiting" ? (productOwner ? "info" : "plain") : TONES[state];
  const fields: Field[] = [
    { label: FIELDS.status, value: words.statusWords(item, productOwner), tone },
    { label: FIELDS.started, value: startedOn(item) },
    { label: FIELDS.askedBy, value: words.personWords(item.author, login) },
    { label: FIELDS.updated, value: words.agoWords(item.updated, now) },
  ];
  if (domains.length > 0) fields.push({ label: domains.length === 1 ? FIELDS.domain : FIELDS.domains, value: domains.join(", ") });
  if (item.standing.length > 0) fields.push({ label: FIELDS.requestedBy, value: words.requestersWords(item.standing.map((name) => words.personWords(name, login))) });
  if (decided !== undefined) fields.push({ label: state === "declined" ? FIELDS.declinedBy : FIELDS.acceptedBy, value: words.personWords(decided.by, login, decided.productOwner) });
  if (state === "waiting" || state === "needs-revision") fields.push({ label: FIELDS.comments, value: item.comments === 0 ? words.NO_COMMENTS : String(item.comments) });
  return fields;
}

/** Whether "Asked by" or "Started" shows all of an entry. The title and the domains are not among the facts when they do. */
function isInOurFields(item: ItemDetail, { name, values }: Entry): boolean {
  const [value, ...more] = values;
  if (value === undefined || more.length > 0) return false;
  return name === "asked_by" ? sameLogin(value.replace(/^@/, ""), item.author) : name === "date" && value === startedOn(item);
}

/** A team's own entry as a field. None when it would not say all of the entry, or could pass for a field of ours. */
function ownField({ name, values }: Entry): Field | undefined {
  const [label, value] = [words.entryLabel(name), values.join(", ")];
  if (KNOWN.includes(name) || OUR_LABELS.has(label.toLowerCase())) return undefined;
  return label === "" || value === "" || label.length > MAX_LABEL || value.length > MAX_VALUE ? undefined : { label, value };
}

/** The top of the file: a field for each entry of the team's own, and as they are written the lines that no field says all of. */
function topOf(item: ItemDetail, facts: readonly Fact[]): { fields: Field[]; lines: Line[] } {
  const fields: Field[] = [];
  const left: Fact[] = [];
  for (const fact of facts) {
    const { entry } = fact;
    const field = entry === undefined || fields.length === MAX_OWN ? undefined : ownField(entry);
    if (field !== undefined) fields.push(field);
    else if (entry === undefined || !isInOurFields(item, entry)) left.push(fact);
  }
  return { fields, lines: movedIn(asWritten(left.flatMap((fact) => fact.lines))) };
}

const heading = (text: string): Block => ({ kind: "heading", text });
const sentence = (text: string): Block => ({ kind: "lines", lines: [{ spans: [{ text }] }] });
/** What someone wrote along the way: as it is and moved in, never drawn, so it can't pass for a heading or a section. */
const theirWords = (text: string): Block => ({ kind: "lines", lines: movedIn(asWritten([text])) });

const CHANGE_SIGNS: Record<ChangedLine["change"], { sign: string; tone: Tone }> = { removed: { sign: "-", tone: "warn" }, added: { sign: "+", tone: "good" } };
/** Wide enough for either word, so that what changed lines up. */
const CHANGE_WIDTH = 9;

function changedBlock(changed: ChangedLine[] | string): Block {
  if (typeof changed === "string") return sentence(changed);
  const lines = changed.map((line): Line => {
    const { sign, tone } = CHANGE_SIGNS[line.change];
    return { marker: { text: `${sign} ${words.CHANGE_WORDS[line.change].padEnd(CHANGE_WIDTH)}`, tone }, spans: [{ text: words.changedLine(line) }] };
  });
  return { kind: "lines", lines };
}

/** What someone asked to be changed: a list as its items, with room between them, and anything else as they wrote it. */
function requestedBlocks(text: string): Block[] {
  if (text.trim() === "") return [sentence(words.requestedText(text))];
  const items = numberedLines(text);
  return items === undefined ? [theirWords(text)] : items.map((item) => ({ kind: "lines", lines: [item] }));
}

/** What stands above the text: what the person needs to know before they read it, closed by one rule that sets it apart from the text. No rule when nothing stands there: the fields already have one under them. */
function aheadOfText(item: ItemDetail, lastSeen: string | undefined, topLines: readonly Line[]): Block[] {
  const { login } = item.team;
  const { requested, decided } = item;
  const blocks: Block[] = [];
  const sinceLook = lastSeen === undefined ? words.NOTHING_CHANGED : words.changedSince(lastSeen, item.text);
  if (sinceLook !== words.NOTHING_CHANGED) blocks.push(heading(words.CHANGED_SINCE_LOOK), changedBlock(sinceLook));
  if (decided?.reason !== undefined) blocks.push(heading(words.whyDeclined(decided.by, login)), theirWords(decided.reason));
  for (const request of requested) blocks.push(heading(words.askedToChange(request.by, item.author, login)), ...requestedBlocks(request.text));
  const [latest] = requested;
  if (latest !== undefined && item.revised) blocks.push(heading(words.changedSinceRequest(latest.by, login)), changedBlock(words.changedSince(item.before, item.text)));
  if (item.otherFiles.length > 0) blocks.push(heading(words.OTHER_FILES), sentence(words.OTHER_FILES_TOO), { kind: "lines", lines: movedIn(asWritten(item.otherFiles)) });
  if (topLines.length > 0) blocks.push(heading(words.ALSO_AT_THE_TOP), { kind: "lines", lines: topLines });
  return blocks.length === 0 ? blocks : [...blocks, { kind: "rule" }];
}

/** What is particular to one showing of an item. */
export interface Showing {
  message?: Message;
  /** The text the person had on screen when what they chose was refused because it had changed. */
  lastSeen?: string;
}

/** What an item shows on the panel, to the person whose sign-in read it. */
export function viewOf(item: ItemDetail, now: Date, { message, lastSeen }: Showing = {}): PanelContent {
  const shown = { kind: words.PANEL_KIND, title: item.intent.title, ...(message !== undefined ? { message } : {}) };
  const ours = ourFields(item, now);
  if (item.unreadable === true) return { ...shown, fields: ours, body: [sentence(words.unreadableWords(item.url))] };

  const { facts, body } = partsOf(item.text, item.intent);
  const top = topOf(item, facts);
  return {
    ...shown,
    fields: [...ours, ...top.fields],
    body: [...aheadOfText(item, lastSeen, top.lines), { kind: "markdown", text: visibleDocument(body) }, ...historyBlocks(item.history, item.team.login, now)],
  };
}

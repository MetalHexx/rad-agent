/**
 * What the panel shows of an intent: its fields and its text, for the person looking. Everything the agent can read in
 * the document, the person sees here, whether a field says it or not. The words are in `words.ts`, and text from GitHub
 * is cleaned here (`text.ts`), because the panel draws what it is given.
 */
import type { Block, Field, Line, PanelContent, Tone } from "../tui-components/panel/index.js";
import { partsOf, type Entry, type Fact } from "./facts.js";
import { KNOWN } from "./intent.js";
import type { ItemDetail } from "./item.js";
import { sameLogin, type WorkState } from "./state.js";
import { visibleDocument, writtenLines } from "./text.js";
import * as words from "./words.js";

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
  if (item.requestedBy !== undefined) fields.push({ label: FIELDS.requestedBy, value: words.personWords(item.requestedBy, login) });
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
  const lines = writtenLines(left.flatMap((fact) => fact.lines)).map((line) => ({ indent: line.length - line.trimStart().length, spans: [{ text: line.trim() }] }));
  return { fields, lines };
}

const markdown = (text: string): Block => ({ kind: "markdown", text: visibleDocument(text) });

/** What an item shows on the panel, to the person whose sign-in read it. */
export function viewOf(item: ItemDetail, now: Date): PanelContent {
  const shown = { kind: words.PANEL_KIND, title: item.intent.title };
  const ours = ourFields(item, now);
  if (item.unreadable === true) return { ...shown, fields: ours, body: [{ kind: "lines", lines: [{ spans: [{ text: words.unreadableWords(item.url) }] }] }] };

  const { facts, body } = partsOf(item.text, item.intent);
  const top = topOf(item, facts);
  const requested = item.state === "needs-revision" ? item.requestedChanges : undefined;
  const blocks: Block[] = [];
  if (requested !== undefined) blocks.push({ kind: "heading", text: words.askedForChanges(requested.by) }, markdown(words.requestedText(requested.text)));
  if (top.lines.length > 0) blocks.push({ kind: "heading", text: words.ALSO_AT_THE_TOP }, { kind: "lines", lines: top.lines });
  return { ...shown, fields: [...ours, ...top.fields], body: [...blocks, markdown(body)] };
}

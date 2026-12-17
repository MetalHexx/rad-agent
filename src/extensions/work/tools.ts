import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { GitHubSource } from "../../github/client.js";
import { MAX_LAYER, fetchTeamLayers, readPersonLayer } from "../../team/instructions.js";
import { mergeProposed, proposeChange } from "../../team/change.js";
import { fetchTeam, withGitHub, type Failure } from "../../team/shared.js";
import { productOwners } from "../../team/team-file.js";
import * as teamWords from "../../team/words.js";
import { WORK_ITEM, WORK_ITEMS, WORK_ITEMS_DESCRIPTION, WORK_ITEMS_LABEL, WORK_ITEMS_PARAMETERS, awarenessText } from "../../work/awareness.js";
import { askToLook, sendBack } from "../../work/decide.js";
import { checkDomains, registryDomains } from "../../work/domains.js";
import { createFinder, type FindInput } from "../../work/find.js";
import { parseId } from "../../work/id.js";
import { DEFAULTS, TOPICS, isTopic } from "../../work/instructions.js";
import { actionsFor, fetchItem, type ItemDetail } from "../../work/item.js";
import { saveWork, startWork, type DraftText } from "../../work/save.js";
import { sameLogin, type WorkState } from "../../work/state.js";
import * as words from "../../work/words.js";
import { instructionsWithAreas, teamLayers, type AgentOptions } from "./agent.js";
import { openItem } from "./open.js";
import { dialogsOf, type WorkSession } from "./session.js";

export type WorkToolsOptions = Pick<AgentOptions, "workDir" | "registryDir">;

const STATES: readonly string[] = ["draft", "waiting", "sent-back", "accepted", "declined"];
const ACTIONS = "save, read, show, find, send_back, look or instructions";

/** Fixed text: nothing in it is a count, a date or a name. */
const WORK_ITEM_PARAMETERS = {
  type: "object",
  properties: {
    action: { type: "string", description: `One of: ${ACTIONS}.` },
    id: { type: "string", description: "The work item. For save, the one to save over; leave out to start a new one." },
    title: { type: "string", description: "save: a short title." },
    text: { type: "string", description: "save: the intent. look: a note. instructions: the new text." },
    domains: { type: "array", items: { type: "string" }, description: "save: product areas." },
    words: { type: "string", description: "find: words in the title or text." },
    person: { type: "string", description: "find: who asked. look: who to ask." },
    from: { type: "string", description: "find: first day, yyyy-mm-dd." },
    to: { type: "string", description: "find: last day, yyyy-mm-dd." },
    domain: { type: "string", description: "find: a product area." },
    state: { type: "string", description: "find: draft, waiting, sent-back, accepted or declined." },
    page: { type: "integer", minimum: 1, description: "find: from 1." },
    points: { type: "array", items: { type: "string" }, description: "send_back: what to change, one point each." },
    topic: { type: "string", description: "instructions: interview, intent, briefing or send-back." },
    layer: { type: "string", description: "instructions: person (default) or team." },
  },
  required: ["action"],
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
const reply = (answer: string) => ({ content: [{ type: "text" as const, text: answer }], details: undefined });
const lowerAt = (value: string): string => value.trim().replace(/^@/, "").toLowerCase();

/**
 * The work extension's two tools and its prompt section. `work_items` is always on and loads `work_item` the first
 * time it is used (`turnOn`): adding a tool keeps the prompt cache on current models, taking one away would not, so
 * it is never removed.
 */
export function registerWorkTools(pi: ExtensionAPI, session: WorkSession, o: WorkToolsOptions): { turnOn: () => void } {
  const find = createFinder();

  function turnOn(): void {
    try {
      const active = pi.getActiveTools();
      if (!active.includes(WORK_ITEM)) pi.setActiveTools([...active, WORK_ITEM]);
    } catch {}
  }

  let section: string | undefined;
  pi.on("session_start", () => {
    section = undefined;
  });
  pi.on("before_agent_start", (event) => {
    try {
      section ??= awarenessText({ connected: session.repo() !== undefined, productOwner: session.seen()?.productOwner === true });
      event.systemPromptOptions.sections[WORK_ITEMS] = section;
    } catch {}
  });

  pi.registerTool({
    name: WORK_ITEMS,
    label: WORK_ITEMS_LABEL,
    description: WORK_ITEMS_DESCRIPTION,
    parameters: WORK_ITEMS_PARAMETERS,
    async execute(_id, _params, _signal, _update, ctx) {
      try {
        if (session.repo() === undefined) {
          if (!ctx.hasUI) return reply(words.NOT_CONNECTED);
          const connected = await session.ensureConnected(dialogsOf(ctx));
          if (connected.kind === "failed") return reply(connected.text);
          if (connected.kind !== "connected") return reply(words.NOT_CONNECTED);
        }
        turnOn();
        return reply(`${await instructionsWithAreas(session, o, ["interview", "intent"])}\n\nThe work_item tool is loaded now.`);
      } catch {
        return reply(words.COULDNT_DO);
      }
    },
  });

  const work: ToolDefinition = {
    name: WORK_ITEM,
    label: "Work item",
    description:
      "Write up, read, show and find the team's work items, send one back with points, ask a teammate to take a look, and read or change the instructions you follow for them. Get the person's agreement in the chat before saving an intent; sending back, asking and changing instructions ask them on screen. Accepting, declining and putting up are the person's, in /work.",
    parameters: WORK_ITEM_PARAMETERS,
    defaultActive: false,
    executionMode: "sequential",
    async execute(_id, params, _signal, _update, ctx) {
      try {
        return reply(await act(isRecord(params) ? params : {}, ctx));
      } catch {
        return reply(words.COULDNT_DO);
      }
    },
  };
  pi.registerTool(work);

  // ---- GitHub, and what was read ---------------------------------------------------------------------------------------

  async function github<T>(doing: string, fn: (src: GitHubSource) => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
    const shared = session.shared();
    if (shared === undefined) return { ok: false, text: words.NOT_CONNECTED };
    return withGitHub(shared, doing, fn);
  }

  /** The agent is given this text, so a later save or send back may rest on it. */
  function given(item: ItemDetail): string {
    if (item.unreadable !== true) session.read.set(item.id, item.blob);
    return words.itemForAgent(item);
  }

  const lost = (failure: Failure): string => `${failure.text} ${words.STILL_IN_CHAT}`;

  async function fetched(id: string): Promise<{ item: ItemDetail } | { stop: string }> {
    const got = await github("look at that intent", (src) => fetchItem(src, id));
    if (!got.ok) return { stop: lost(got) };
    return got.value === undefined ? { stop: words.GONE } : { item: got.value };
  }

  /** Whether `item` is what the agent last read; when it isn't, the answer that shows how it reads now. */
  function stale(item: ItemDetail): string | undefined {
    const known = session.read.get(item.id);
    if (known === item.blob) return undefined;
    return `${known === undefined ? words.NOT_READ : words.CHANGED}\n\n${given(item)}`;
  }

  // ---- the actions -----------------------------------------------------------------------------------------------------

  async function act(p: Record<string, unknown>, ctx: ExtensionContext): Promise<string> {
    const action = text(p["action"]);
    const id = text(p["id"]);
    switch (action) {
      case "save":
        return save(p, id, ctx);
      case "read":
      case "show":
      case "send_back":
      case "look": {
        if (id === undefined) return words.NEEDS_ID;
        if (parseId(id) === undefined) return words.GONE;
        if (action === "show") return (await openItem(session, id, ctx)).text;
        if (action === "read") {
          const got = await fetched(id);
          return "stop" in got ? got.stop : given(got.item);
        }
        return action === "send_back" ? sendBackAction(id, list(p["points"]), ctx) : lookAction(id, text(p["person"]), text(p["text"]), ctx);
      }
      case "find":
        return findAction(p);
      case "instructions":
        return instructionsAction(text(p["topic"]), p["layer"], text(p["text"]), ctx);
      default:
        return words.UNKNOWN_ACTION;
    }
  }

  async function save(p: Record<string, unknown>, id: string | undefined, ctx: ExtensionContext): Promise<string> {
    if (!ctx.hasUI) return words.NO_SCREEN;
    const title = text(p["title"]);
    if (title === undefined) return words.NEEDS_TITLE;
    const body = text(p["text"]);
    if (body === undefined) return words.NEEDS_TEXT;
    if (id !== undefined && parseId(id) === undefined) return words.GONE;

    const asked = list(p["domains"]);
    const known = registryDomains(o.registryDir);
    let domains: string[] | undefined;
    let note: string | undefined;
    if (asked.length > 0 && known === undefined) note = words.NO_DOMAINS_KEPT;
    else if (asked.length > 0 && known !== undefined) {
      const checked = checkDomains(asked, known);
      if (checked.unknown.length > 0) return words.unknownDomains(checked.unknown);
      domains = checked.domains;
    }
    const draft: DraftText = { title, body, ...(domains !== undefined ? { domains } : {}) };

    let over: { id: string; blob: string } | undefined;
    if (id !== undefined) {
      const got = await fetched(id);
      if ("stop" in got) return got.stop;
      const behind = stale(got.item);
      if (behind !== undefined) return behind;
      if (!sameLogin(got.item.author, got.item.team.login) && !(await ctx.ui.confirm(words.SAVE_OVER_TITLE, words.saveOverMessage(got.item.title, got.item.author)))) return words.SAID_NO;
      over = { id, blob: got.item.blob };
    }

    const saved = await github("save it", async (src) => (over === undefined ? startWork(src, draft, session.now()) : saveWork(src, over, draft)));
    if (!saved.ok) return lost(saved);
    const result = saved.value;
    if (!result.ok) {
      const newer = (result as { newer?: ItemDetail }).newer;
      return newer === undefined ? result.text : `${result.text}\n\n${given(newer)}`;
    }
    given(result.item);
    const opened = await openItem(session, result.item.id, ctx);
    return words.savedWords({ started: over === undefined, title: result.item.title, id: result.item.id, chose: opened.text, ...(note !== undefined ? { note } : {}) });
  }

  async function sendBackAction(id: string, points: string[], ctx: ExtensionContext): Promise<string> {
    if (!ctx.hasUI) return words.NO_SCREEN;
    const kept = points.map((point) => point.trim()).filter((point) => point !== "");
    if (kept.length === 0) return words.NO_POINTS;
    const got = await fetched(id);
    if ("stop" in got) return got.stop;
    const { item } = got;
    const behind = stale(item);
    if (behind !== undefined) return behind;
    if (!actionsFor(item).includes("send-back")) return words.noLonger("send-back");
    if (!(await ctx.ui.confirm(words.SEND_BACK_TITLE, words.sendBackMessage(item.title, item.author, kept)))) return words.SAID_NO;
    const sent = await github("send it back", (src) => sendBack(item, kept, { src, sleep: session.sleep }));
    if (!sent.ok) return lost(sent);
    if (sent.value.ok) return sent.value.text;
    return sent.value.changed === undefined ? sent.value.text : `${sent.value.text}\n\n${given(sent.value.changed)}`;
  }

  async function lookAction(id: string, person: string | undefined, note: string | undefined, ctx: ExtensionContext): Promise<string> {
    if (!ctx.hasUI) return words.NO_SCREEN;
    if (person === undefined) return words.NEEDS_PERSON;
    const got = await fetched(id);
    if ("stop" in got) return got.stop;
    const { item } = got;
    if (item.team.file.kind !== "ok") return words.NO_TEAM_FILE;
    const members = item.team.file.team.members;
    const wanted = lowerAt(person);
    const exact = members.filter((member) => member.github.toLowerCase() === wanted || member.name.trim().toLowerCase() === wanted);
    const matches = exact.length > 0 ? exact : members.filter((member) => wanted.length >= 2 && member.name.toLowerCase().includes(wanted));
    if (matches.length === 0) return words.noOneCalled(person, members.map((member) => member.name.trim() || member.github));
    if (matches.length > 1) return words.manyCalled(person, matches.map((member) => member.github));
    const member = matches[0]!;
    if (!(await ctx.ui.confirm(words.LOOK_TITLE, words.lookMessage(item.title, member.name.trim() || member.github, member.github, note)))) return words.SAID_NO;
    const asked = await github("ask them", (src) => askToLook(item, member.github, note, { src, sleep: session.sleep }));
    if (!asked.ok) return asked.text;
    return asked.value.text;
  }

  async function findAction(p: Record<string, unknown>): Promise<string> {
    const state = text(p["state"]);
    const page = typeof p["page"] === "number" && Number.isInteger(p["page"]) && p["page"] >= 1 ? p["page"] : undefined;
    const input: FindInput = {
      ...(text(p["words"]) !== undefined ? { words: text(p["words"])! } : {}),
      ...(text(p["person"]) !== undefined ? { person: text(p["person"])! } : {}),
      ...(text(p["from"]) !== undefined ? { from: text(p["from"])! } : {}),
      ...(text(p["to"]) !== undefined ? { to: text(p["to"])! } : {}),
      ...(text(p["domain"]) !== undefined ? { domain: text(p["domain"])! } : {}),
      ...(state !== undefined && STATES.includes(state) ? { state: state as WorkState } : {}),
      ...(page !== undefined ? { page } : {}),
    };
    const found = await github("search the work items", (src) => find(src, input));
    return found.ok ? words.foundWords(found.value, page ?? 1) : found.text;
  }

  // ---- instructions ----------------------------------------------------------------------------------------------------

  async function instructionsAction(topic: string | undefined, layer: unknown, change: string | undefined, ctx: ExtensionContext): Promise<string> {
    if (topic === undefined || !isTopic(topic)) return words.unknownTopic(TOPICS);
    const fallback = DEFAULTS[topic];
    if (change === undefined) {
      const team = (await teamLayers(session, [topic]))[topic];
      const person = readPersonLayer(o.workDir, topic);
      return words.layersWords(topic, {
        fallback,
        ...(team !== undefined ? { team: { text: team.text, replaces: team.replaces } } : {}),
        ...(person !== undefined ? { person } : {}),
      });
    }
    if (!ctx.hasUI) return words.NO_SCREEN;
    const after = change.trim();
    if ([...after].length > MAX_LAYER) return words.layerTooLong(MAX_LAYER);
    const which = layer === undefined || layer === "person" ? "person" : layer === "team" ? "team" : undefined;
    if (which === undefined) return words.UNKNOWN_LAYER;
    return which === "person" ? writePerson(topic, after, ctx) : proposeTeam(topic, after, ctx);
  }

  async function writePerson(topic: string, after: string, ctx: ExtensionContext): Promise<string> {
    const before = readPersonLayer(o.workDir, topic);
    if (!(await ctx.ui.confirm(words.CHANGE_INSTRUCTIONS_TITLE, words.changeInstructionsMessage({ layer: "person", topic, before, after })))) return words.SAID_NO;
    const dir = join(o.workDir, "instructions");
    const file = join(dir, `${topic}.md`);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.tmp`, `${after}\n`);
      renameSync(`${file}.tmp`, file);
    } catch {
      return words.COULDNT_WRITE_INSTRUCTIONS;
    }
    return words.personInstructionsSaved(topic);
  }

  async function proposeTeam(topic: string, after: string, ctx: ExtensionContext): Promise<string> {
    const path = `team/instructions/${topic}.md`;
    const looked = await github("read the team's instructions", async (src) => (await fetchTeamLayers(src, [topic]))[topic]);
    if (!looked.ok) return lost(looked);
    const before = looked.value;
    if (!(await ctx.ui.confirm(words.CHANGE_INSTRUCTIONS_TITLE, words.changeInstructionsMessage({ layer: "team", topic, before: before?.text, after })))) return words.SAID_NO;
    const file = `${before?.replaces === true ? "---\nreplaces_default: true\n---\n" : ""}${after}\n`;

    const opened = await github("open the change", async (src) => {
      const fresh = (await fetchTeamLayers(src, [topic]))[topic];
      if (fresh?.sha !== before?.sha) return { kind: "stale" as const };
      const now = await fetchTeam(src);
      const proposed = await proposeChange(src, now, { path, text: file, ...(before !== undefined ? { sha: before.sha } : {}), title: `Change the ${topic} instructions`, what: `Changes what the agent is told about ${topic} for work items.` }, session.now());
      if (!proposed.ok) return { kind: "failed" as const, text: proposed.text };
      const owners = now.file.kind === "ok" ? productOwners(now.file.team).map((member) => member.github) : [];
      return { kind: "opened" as const, proposed, owner: now.productOwner, owners };
    });
    if (!opened.ok) return lost(opened);
    const done = opened.value;
    if (done.kind === "stale") return teamWords.CHANGED_SINCE;
    if (done.kind === "failed") return done.text;
    const { proposed } = done;
    if (!done.owner) return teamWords.needsOwner(done.owners, proposed.url);
    const choice = await ctx.ui.select(teamWords.openedTitle(proposed.url), [teamWords.OPTION_MERGE_NOW, teamWords.OPTION_LEAVE_OPEN]);
    if (choice !== teamWords.OPTION_MERGE_NOW) return teamWords.leftOpen(proposed.url);
    const merged = await github("merge the change", (src) => mergeProposed(src, proposed, session.sleep));
    if (!merged.ok) return teamWords.mergeNotDone(merged.text, proposed.url);
    return merged.value.ok ? teamWords.MERGED : teamWords.mergeNotDone(merged.value.text, proposed.url);
  }

  return { turnOn };
}

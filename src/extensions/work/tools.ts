import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { sameLogin } from "../../github/address.js";
import type { GitHubSource } from "../../github/client.js";
import { membersCalled } from "../../team/team-file.js";
import { foundWords, itemForAgent, openedForAgent, savedForAgent, type Opened } from "../../work/agent-words.js";
import { WORK_ITEM, WORK_ITEMS, WORK_ITEMS_DESCRIPTION, WORK_ITEMS_LABEL, WORK_ITEMS_PARAMETERS, awarenessText } from "../../work/awareness.js";
import { askToLook, requestChanges, sameAs } from "../../work/decide.js";
import { checkDomains, registryDomains } from "../../work/domains.js";
import { createFinder, type FindInput } from "../../work/find.js";
import { parseId } from "../../work/id.js";
import { TEXT_OR_REMOVE, unknownTopic } from "../../work/instruction-words.js";
import { TOPICS, isTopic } from "../../work/instructions.js";
import { actionsFor, fetchItem, type ItemDetail } from "../../work/item.js";
import { saveWork, startWork, type DraftText } from "../../work/save.js";
import { isState } from "../../work/state.js";
import * as words from "../../work/words.js";
import { dialogsOf, say } from "../dialogs.js";
import { changeLayer, instructionsToStart, readLayers, type WorkFolders } from "./instructions.js";
import { openItem } from "./open.js";
import { onTeamRepo, type WorkSession } from "./session.js";

/** Fixed text: nothing in it is a count, a date or a name. Each action names what it takes, so a parameter only says what its name doesn't. */
const WORK_ITEM_PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      description:
        "save (title, text, domains; id to save over one), read (id), show (id), find (words, person, from, to, domain, state, page), " +
        "request_changes (id, changes), look (id, person, text) or instructions (topic, layer, text, remove).",
    },
    id: { type: "string" },
    title: { type: "string" },
    text: { type: "string", description: "look: a note in the first person, as the person would write it: tidy, complete, their meaning, nothing added. instructions: the whole new text." },
    domains: { type: "array", items: { type: "string" }, description: "Product areas." },
    words: { type: "string" },
    person: { type: "string", description: "find: who asked. look: who to ask." },
    from: { type: "string", description: "yyyy-mm-dd, and so is to." },
    to: { type: "string" },
    domain: { type: "string" },
    state: { type: "string", description: "draft, waiting, needs-revision, accepted or declined." },
    page: { type: "integer", minimum: 1 },
    changes: { type: "array", items: { type: "string" }, description: "One change each." },
    topic: { type: "string", description: "interview, intent, briefing or request-changes." },
    layer: { type: "string", description: "person (default) or team." },
    remove: { type: "boolean", description: "true takes away all that was added." },
  },
  required: ["action"],
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
const reply = (answer: string) => ({ content: [{ type: "text" as const, text: answer }], details: undefined });

/** What an action answers: the words, and `ended` when nothing is left to say. */
type Answer = string | { text: string; ended: true };

/**
 * After a button that worked the person has read the notice on screen, and after one that hands the intent over the agent
 * is about to be told what to do, so either way its turn ends there and it adds nothing; the answer still goes into its
 * history. Anything else, a failure too, leaves it to speak.
 */
const afterChoice = (opened: Opened, answer: string): Answer => (opened.kind === "done" || opened.kind === "handed over" ? { text: answer, ended: true } : answer);

/**
 * The work extension's two tools and its prompt section. `work_items` is always on and loads `work_item` the first
 * time it is used (`turnOn`): adding a tool keeps the prompt cache on current models, taking one away would not, so
 * it is never removed.
 */
export function registerWorkTools(pi: ExtensionAPI, session: WorkSession, o: WorkFolders): { turnOn: () => void } {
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
        return reply(`${await instructionsToStart(session, o)}\n\nThe work_item tool is loaded now.`);
      } catch {
        return reply(words.COULDNT_DO);
      }
    },
  });

  const work: ToolDefinition = {
    name: WORK_ITEM,
    label: "Work item",
    description:
      "Work with the team's intents. show opens one on the person's screen (what 'show me' means); read gives only you its text. " +
      "save only after the person said yes to saving. look asks a teammate to take a look. instructions reads or changes how you handle intents. " +
      "request_changes, look and changing instructions ask the person on screen. Only the person accepts, declines or submits, in /work.",
    parameters: WORK_ITEM_PARAMETERS,
    defaultActive: false,
    executionMode: "sequential",
    async execute(_id, params, _signal, _update, ctx) {
      try {
        const answer = await act(isRecord(params) ? params : {}, ctx);
        return typeof answer === "string" ? reply(answer) : { ...reply(answer.text), terminate: true };
      } catch {
        return reply(words.COULDNT_DO);
      }
    },
  };
  pi.registerTool(work);

  // ---- GitHub, and what was read ---------------------------------------------------------------------------------------

  const github = <T>(doing: string, fn: (src: GitHubSource) => Promise<T>) => onTeamRepo(session, doing, fn);

  /** The agent is given this text, so a later save or request for changes may rest on it. */
  function given(item: ItemDetail): string {
    if (item.unreadable !== true) session.read.set(item.id, item.blob);
    return itemForAgent(item);
  }

  async function fetched(id: string): Promise<{ item: ItemDetail } | { stop: string }> {
    const got = await github("look at that intent", (src) => fetchItem(src, id));
    if (!got.ok) return { stop: words.stillInChat(got.text) };
    return got.value === undefined ? { stop: words.GONE } : { item: got.value };
  }

  /** Nothing when `item` is what the agent last read. Otherwise the answer that shows how it reads now, after `changed` when the agent read an earlier text. */
  function stale(item: ItemDetail, changed: string): string | undefined {
    const known = session.read.get(item.id);
    if (known === item.blob) return undefined;
    return `${known === undefined ? words.NOT_READ : changed}\n\n${given(item)}`;
  }

  // ---- the actions -----------------------------------------------------------------------------------------------------

  async function act(p: Record<string, unknown>, ctx: ExtensionContext): Promise<Answer> {
    const action = text(p["action"]);
    const id = text(p["id"]);
    switch (action) {
      case "save":
        return save(p, id, ctx);
      case "read":
      case "show":
      case "request_changes":
      case "look": {
        if (id === undefined) return words.NEEDS_ID;
        if (parseId(id) === undefined) return words.GONE;
        if (action === "show") {
          const opened = await openItem(session, id, ctx);
          return afterChoice(opened, openedForAgent(opened));
        }
        if (action === "read") {
          const got = await fetched(id);
          return "stop" in got ? got.stop : given(got.item);
        }
        return action === "request_changes" ? requestChangesAction(id, list(p["changes"]), ctx) : lookAction(id, text(p["person"]), text(p["text"]), ctx);
      }
      case "find":
        return findAction(p);
      case "instructions":
        return instructionsAction(p, ctx);
      default:
        return words.UNKNOWN_ACTION;
    }
  }

  async function save(p: Record<string, unknown>, id: string | undefined, ctx: ExtensionContext): Promise<Answer> {
    if (!ctx.hasUI) return words.NO_SCREEN;
    const title = text(p["title"]);
    if (title === undefined) return words.NEEDS_TITLE;
    const body = text(p["text"]);
    if (body === undefined) return words.NEEDS_TEXT;
    if (id !== undefined && parseId(id) === undefined) return words.GONE;

    const asked = list(p["domains"]);
    const known = registryDomains(o.registryDir);
    let domains: string[] | undefined;
    const notes: string[] = [];
    if (asked.length > 0 && known === undefined) notes.push(words.NO_DOMAINS_KEPT);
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
      const behind = stale(got.item, words.CHANGED_SAVE);
      if (behind !== undefined) return behind;
      if (!sameLogin(got.item.author, got.item.team.login) && !(await ctx.ui.confirm(words.SAVE_OVER_TITLE, words.saveOverMessage(got.item.title, got.item.author)))) return words.SAID_NO;
      over = { id, blob: got.item.blob };
    }

    const saved = await github("save it", async (src) => (over === undefined ? startWork(src, draft, session.now()) : saveWork(src, over, draft)));
    if (!saved.ok) return words.stillInChat(saved.text);
    const result = saved.value;
    if (!result.ok) return result.newer === undefined ? result.text : `${result.text}\n\n${given(result.newer)}`;
    const { item } = result;
    // Someone else's text that came right after it is not one the agent knows, and it must not save over that.
    if (result.overtaken === true) notes.push(words.OVERTAKEN_FOR_AGENT);
    else given(item);
    const opened = await openItem(session, item.id, ctx, { saved: result.overtaken === true ? "overtaken" : "ours" });
    // A note is news the person may not have seen on screen, so the agent has something to say.
    const told = savedForAgent({ started: over === undefined, title, id: item.id, notes }, opened);
    return notes.length === 0 ? afterChoice(opened, told) : told;
  }

  async function requestChangesAction(id: string, changes: string[], ctx: ExtensionContext): Promise<Answer> {
    if (!ctx.hasUI) return words.NO_SCREEN;
    const kept = changes.map((change) => change.trim()).filter((change) => change !== "");
    if (kept.length === 0) return words.NO_CHANGES_GIVEN;
    const got = await fetched(id);
    if ("stop" in got) return got.stop;
    const { item } = got;
    const seen = session.onScreen.get(id);
    if (seen !== undefined && !sameAs(seen, item)) {
      const opened = await openItem(session, id, ctx, { refused: { text: words.changedMeanwhile("request-changes"), lastSeen: seen } });
      return afterChoice(opened, `${words.NOT_WHAT_THEY_SAW} ${openedForAgent(opened)}`);
    }
    const behind = stale(item, words.changedMeanwhile("request-changes"));
    if (behind !== undefined) return behind;
    if (!actionsFor(item).includes("request-changes")) return words.noLonger("request-changes");
    if (!(await ctx.ui.confirm(words.requestChangesTitle(item.author), words.requestChangesMessage(item.title, kept)))) return words.SAID_NO;
    const sent = await github("request the changes", (src) => requestChanges(item, kept, { src, sleep: session.sleep }));
    if (!sent.ok) return words.stillInChat(sent.text);
    if (sent.value.ok) {
      // Sent: the person reads it here, as they do after a button in the panel, so the agent keeps what happened and says nothing more.
      say(ctx, sent.value.text);
      return { text: words.readOnScreen(sent.value.text), ended: true };
    }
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
    const matches = membersCalled(members, person);
    if (matches.length === 0) return words.noOneCalled(person, members.map((member) => member.name.trim() || member.github));
    if (matches.length > 1) return words.manyCalled(person, matches.map((member) => member.github));
    const member = matches[0]!;
    if (!(await ctx.ui.confirm(words.lookTitle(member), words.lookMessage(item.title, words.askComment(member.github, note))))) return words.SAID_NO;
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
      ...(state !== undefined && isState(state) ? { state } : {}),
      ...(page !== undefined ? { page } : {}),
    };
    const found = await github("search the work items", (src) => find(src, input));
    return found.ok ? foundWords(found.value, page ?? 1) : found.text;
  }

  /** Only `remove: true` takes anything away. Empty text is no text, and only reads. */
  async function instructionsAction(p: Record<string, unknown>, ctx: ExtensionContext): Promise<string> {
    const topic = text(p["topic"]);
    if (topic === undefined || !isTopic(topic)) return unknownTopic(TOPICS);
    const written = text(p["text"]);
    const remove = p["remove"] === true;
    if (remove && written !== undefined) return TEXT_OR_REMOVE;
    const at = { topic, layer: p["layer"] };
    if (remove) return changeLayer(session, o.workDir, at, { remove }, ctx);
    return written === undefined ? readLayers(session, o.workDir, topic) : changeLayer(session, o.workDir, at, { text: written }, ctx);
  }

  return { turnOn };
}

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { composeInstructions, fetchTeamLayers, readPersonLayer } from "../../team/instructions.js";
import { withGitHub } from "../../team/shared.js";
import { BRIEF_MAX_TOKENS, briefingRequest, readBriefing } from "../../work/briefing.js";
import { productAreasText, registryDomains } from "../../work/domains.js";
import { DEFAULTS, HAND_OVER, type Topic } from "../../work/instructions.js";
import { itemForAgent } from "../../work/words.js";
import type { AgentSide, WorkSession } from "./session.js";

export interface AgentOptions {
  /** `builtinDir(stateDir, "work")`: the person's own instructions live under it. */
  workDir: string;
  /** `builtinDir(stateDir, "repo-registry")`: the registry's local copy, read and never fetched. */
  registryDir: string;
  /** Adds the full work tool to the active tools, once a session. */
  turnOn: () => void;
}

/** The team's file for each topic, or none: a failure to read them only means the default and the person's own are used. */
export async function teamLayers(session: WorkSession, topics: readonly Topic[]): ReturnType<typeof fetchTeamLayers> {
  const shared = session.shared();
  if (shared === undefined) return {};
  const got = await withGitHub(shared, "read the team's instructions", (src) => fetchTeamLayers(src, topics));
  return got.ok ? got.value : {};
}

/** The three layers of each topic composed, one after the other. */
export async function composedInstructions(session: WorkSession, workDir: string, topics: readonly Topic[]): Promise<string> {
  const team = await teamLayers(session, topics);
  return topics
    .map((topic) => {
      const layer = team[topic];
      const person = readPersonLayer(workDir, topic);
      const text = composeInstructions({
        fallback: DEFAULTS[topic],
        ...(layer !== undefined ? { team: { text: layer.text, replaces: layer.replaces } } : {}),
        ...(person !== undefined ? { person } : {}),
      });
      return topics.length === 1 ? text : `Instructions for ${topic}:\n${text}`;
    })
    .join("\n\n");
}

/** The instructions for the topics, with the product areas when a registry is connected. */
export async function instructionsWithAreas(session: WorkSession, o: Pick<AgentOptions, "workDir" | "registryDir">, topics: readonly Topic[]): Promise<string> {
  const text = await composedInstructions(session, o.workDir, topics);
  const areas = registryDomains(o.registryDir);
  return areas === undefined || areas.length === 0 ? text : `${text}\n\n${productAreasText(areas)}`;
}

const isIdle = (ctx: ExtensionContext): boolean => {
  try {
    return ctx.isIdle();
  } catch {
    return false;
  }
};

/** A model pi reports when none is chosen: provider, id and api are all "unknown". */
const isPlaceholder = (model: { provider: string; id: string }): boolean => model.provider === "unknown" || model.id === "unknown";

/**
 * The agent's side of `/work`: starts an interview, hands an item over, and prepares the briefing a product owner
 * reads. Instructions and items go in as hidden messages, never as the person's words; the briefing is a separate
 * request that touches nothing in the chat.
 */
export function createAgentSide(pi: ExtensionAPI, session: WorkSession, o: AgentOptions): AgentSide {
  return {
    async start(idea, ctx) {
      o.turnOn();
      const content = await instructionsWithAreas(session, o, ["interview", "intent"]);
      pi.sendMessage({ customType: "work-instructions", content, display: false }, {});
      pi.sendUserMessage(idea, isIdle(ctx) ? undefined : { deliverAs: "followUp" });
    },

    async handOver(what, item, ctx) {
      o.turnOn();
      if (item.unreadable !== true) session.read.set(item.id, item.blob);
      const parts = [itemForAgent(item), HAND_OVER[what]];
      if (what === "send-back") parts.push(await composedInstructions(session, o.workDir, ["send-back"]));
      if (what === "revise") parts.push(await instructionsWithAreas(session, o, ["intent"]));
      const message = { customType: "work-item", content: parts.join("\n\n"), display: false };
      if (what !== "revise") pi.sendMessage(message, {});
      else pi.sendMessage(message, isIdle(ctx) ? { triggerTurn: true } : { deliverAs: "followUp" });
    },

    async brief(item, ctx, signal) {
      try {
        const model = ctx.model;
        if (model === undefined || isPlaceholder(model) || item.unreadable === true) return undefined;
        const systemPrompt = await composedInstructions(session, o.workDir, ["briefing"]);
        if (signal.aborted) return undefined;
        const result = await ctx.modelRegistry.complete(
          model,
          { systemPrompt, messages: [{ role: "user", content: briefingRequest(item), timestamp: session.now().getTime() }] },
          { maxTokens: BRIEF_MAX_TOKENS, signal },
        );
        pi.appendUsage({ kind: "work", provider: result.provider, model: result.model, usage: result.usage, note: "briefing" });
        if (signal.aborted || result.stopReason === "error" || result.stopReason === "aborted") return undefined;
        const answer = result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
        const lines = readBriefing(answer);
        return lines.length === 0 ? undefined : lines;
      } catch {
        return undefined;
      }
    },
  };
}

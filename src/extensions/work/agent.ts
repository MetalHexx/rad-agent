import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRIEF_MAX_TOKENS, briefingRequest, readBriefing } from "../../work/briefing.js";
import { HAND_OVER } from "../../work/instructions.js";
import { itemForAgent } from "../../work/words.js";
import { composedInstructions, instructionsWithAreas, type WorkFolders } from "./instructions.js";
import type { AgentSide, WorkSession } from "./session.js";

export interface AgentOptions extends WorkFolders {
  /** Adds the full work tool to the active tools, once a session. */
  turnOn: () => void;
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
      if (what === "request-changes") parts.push(await composedInstructions(session, o.workDir, ["request-changes"]));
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

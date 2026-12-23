import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { itemForAgent } from "../../work/agent-words.js";
import { handOverText } from "../../work/instructions.js";
import type { HandedOver } from "../../work/state.js";
import { composedInstructions, instructionsToStart, instructionsWithAreas, type WorkFolders } from "./instructions.js";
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

/**
 * The agent's side of `/work`: starts an interview and hands an item over. Instructions and items go in as hidden
 * messages, never as the person's words.
 */
export function createAgentSide(pi: ExtensionAPI, session: WorkSession, o: AgentOptions): AgentSide {
  /** The instructions that go with an item, from their three layers. */
  const instructionsFor = (what: HandedOver): Promise<string> => {
    if (what === "revise") return instructionsWithAreas(session, o, ["intent"]);
    return composedInstructions(session, o.workDir, [what === "ask" ? "briefing" : what]);
  };

  return {
    async start(idea, ctx) {
      o.turnOn();
      const content = await instructionsToStart(session, o);
      pi.sendMessage({ customType: "work-instructions", content, display: false }, {});
      pi.sendUserMessage(idea, isIdle(ctx) ? undefined : { deliverAs: "followUp" });
    },

    async handOver(what, item, ctx) {
      o.turnOn();
      if (item.unreadable !== true) session.read.set(item.id, item.blob);
      const content = [itemForAgent(item), handOverText(what, item), await instructionsFor(what)].join("\n\n");
      const message = { customType: "work-item", content, display: false };
      // Only the person knows what has to change, so they speak first; otherwise it is the agent's turn at once.
      if (what === "request-changes") pi.sendMessage(message, {});
      else pi.sendMessage(message, isIdle(ctx) ? { triggerTurn: true } : { deliverAs: "followUp" });
    },
  };
}

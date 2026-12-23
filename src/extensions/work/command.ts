import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { withGitHub } from "../../team/shared.js";
import { fetchBoard, type WorkItem } from "../../work/board.js";
import { NOTHING_LISTED, OPTION_CLOSE, OPTION_START, IDEA_TITLE, NOT_CONNECTED, WORK, WORK_DESCRIPTION, listLabel, listTitle } from "../../work/words.js";
import { dialogsOf, say } from "../dialogs.js";
import { openItem } from "./open.js";
import type { WorkSession } from "./session.js";

/** The most lines the list shows. */
const MAX_LINES = 20;

/** `/work`: connects a repo when none is, then lists what waits for the person and what else is open. */
export function registerWorkCommand(pi: ExtensionAPI, session: WorkSession): void {
  pi.registerCommand(WORK, {
    description: WORK_DESCRIPTION,
    handler: async (_args, ctx) => {
      try {
        if (!ctx.hasUI) return;
        await list(session, ctx);
      } catch {}
    },
  });
}

async function list(session: WorkSession, ctx: ExtensionContext): Promise<void> {
  if (session.repo() === undefined) {
    const connected = await session.ensureConnected(dialogsOf(ctx));
    if (connected.kind === "failed") say(ctx, connected.text, "error");
    if (connected.kind !== "connected") return;
  }
  const shared = session.shared();
  if (shared === undefined) {
    say(ctx, NOT_CONNECTED, "warning");
    return;
  }
  const looked = await withGitHub(shared, "look at the work", (src) => fetchBoard(src));
  if (!looked.ok) {
    say(ctx, looked.text, "error");
    return;
  }
  const board = looked.value;
  session.remember(board.team);

  const all = [...board.waitingForMe, ...board.active];
  const shown = all.slice(0, MAX_LINES);
  const canStart = session.agent !== undefined;
  if (shown.length === 0 && !canStart) {
    say(ctx, NOTHING_LISTED);
    return;
  }

  const now = session.now();
  const rows = new Map<string, WorkItem>();
  for (const item of shown) {
    const label = listLabel(item, board.team, now);
    rows.set(rows.has(label) ? `${label} [${item.id}]` : label, item);
  }
  const title = listTitle({
    waiting: Math.min(board.waitingForMe.length, shown.length),
    active: Math.max(0, shown.length - board.waitingForMe.length),
    hidden: all.length - shown.length + board.more,
    agent: canStart,
  });
  const choice = await ctx.ui.select(title, [...rows.keys(), ...(canStart ? [OPTION_START] : []), OPTION_CLOSE]);
  if (choice === undefined || choice === OPTION_CLOSE) return;

  if (choice === OPTION_START && session.agent !== undefined) {
    const idea = (await ctx.ui.input(IDEA_TITLE, ""))?.trim();
    if (idea !== undefined && idea !== "") await session.agent.start(idea, ctx);
    return;
  }
  const picked = rows.get(choice);
  if (picked !== undefined) await openItem(session, picked.id, ctx);
}

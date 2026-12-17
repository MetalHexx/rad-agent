import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { openInBrowser } from "../../github/browser.js";
import type { GitHubSource } from "../../github/client.js";
import { withGitHub } from "../../team/shared.js";
import { couldntOpenBrowser } from "../../team/words.js";
import type { PanelAction } from "../../tui-components/panel/index.js";
import { accept, decline, putUp, type Outcome } from "../../work/decide.js";
import { actionsFor, fetchItem, type ActionId, type ItemDetail } from "../../work/item.js";
import { sameLogin } from "../../work/state.js";
import { ACCEPT_TITLE, CLOSED, COULDNT_SHOW, DECLINE_REASON_TITLE, DECLINE_TITLE, GONE, LABELS, NOT_CONNECTED, acceptMessage, declineMessage, handedOverWords } from "../../work/words.js";
import { showItem } from "./screen.js";
import { say, type WorkSession } from "./session.js";

/** `text` is what happened (or, with nothing to show it on, the intent itself); `decided` is whether the person accepted, declined or put it up. */
export interface OpenResult {
  text: string;
  decided: boolean;
}

const HANDED_OVER: ReadonlySet<ActionId> = new Set<ActionId>(["ask", "send-back", "revise"]);

/**
 * The one way an item gets on screen, from `/work` and from the agent's tool. It shows the item, acts on the choice
 * (accept and decline after their questions, put up at once, the rest handed to the agent), and ends with one notice
 * saying what happened. A no returns to the panel; a changed item shows its new version. Never throws.
 */
export async function openItem(session: WorkSession, id: string, ctx: ExtensionContext): Promise<OpenResult> {
  try {
    return await run(session, id, ctx);
  } catch {
    return { text: COULDNT_SHOW, decided: false };
  }
}

const offered = (session: WorkSession, item: ItemDetail): PanelAction[] =>
  actionsFor(item)
    .filter((action) => session.agent !== undefined || !HANDED_OVER.has(action))
    .map((action) => ({ id: action, label: LABELS[action], ...(action === "github" ? { stays: true } : {}) }));

/** A decision made through GitHub, with a sign-in borrowed for this call; a failure comes back as words. */
async function decide(session: WorkSession, doing: string, fn: (src: GitHubSource) => Promise<Outcome>): Promise<Outcome> {
  const shared = session.shared();
  if (shared === undefined) return { ok: false, text: NOT_CONNECTED };
  const result = await withGitHub(shared, doing, fn);
  return result.ok ? result.value : { ok: false, text: result.text };
}

async function run(session: WorkSession, id: string, ctx: ExtensionContext): Promise<OpenResult> {
  const shared = session.shared();
  if (shared === undefined) {
    say(ctx, NOT_CONNECTED, "warning");
    return { text: NOT_CONNECTED, decided: false };
  }
  const fetched = await withGitHub(shared, "look at that intent", (src) => fetchItem(src, id));
  if (!fetched.ok) {
    say(ctx, fetched.text, "error");
    return { text: fetched.text, decided: false };
  }
  let item = fetched.value;
  if (item === undefined) {
    say(ctx, GONE, "warning");
    return { text: GONE, decided: false };
  }

  const briefed = new Map<string, string[]>();
  for (;;) {
    const current = item;
    const actions = offered(session, current);
    const agent = session.agent;
    const wantsBriefing =
      agent !== undefined &&
      ctx.mode === "tui" &&
      actions.some((action) => action.id === "accept" || action.id === "send-back") &&
      !sameLogin(current.author, current.team.login);
    const shown = await showItem(session, current, ctx, {
      actions,
      stay: async () => {
        if (!(await openInBrowser(current.url, session.run))) say(ctx, couldntOpenBrowser(current.url));
      },
      ...(wantsBriefing
        ? {
            briefing: async (signal: AbortSignal) => {
              const known = briefed.get(current.blob);
              if (known !== undefined) return known;
              const points = await agent.brief(current, ctx, signal);
              if (points !== undefined && !signal.aborted) briefed.set(current.blob, points);
              return points;
            },
          }
        : {}),
    });

    if (shown.kind === "unseen") return { text: shown.text, decided: false };
    if (shown.kind === "closed" || shown.id === "close") return { text: CLOSED, decided: false };
    const action = shown.id as ActionId;

    if (HANDED_OVER.has(action) && session.agent !== undefined) {
      await session.agent.handOver(action as "ask" | "send-back" | "revise", current, ctx);
      const text = handedOverWords(action as "ask" | "send-back" | "revise");
      say(ctx, text);
      return { text, decided: false };
    }

    let reason: string | undefined;
    let outcome: Outcome;
    if (action === "accept") {
      if (!(await ctx.ui.confirm(ACCEPT_TITLE, acceptMessage(current.title)))) continue;
      outcome = await decide(session, "accept it", (src) => accept(current, { src, sleep: session.sleep }));
    } else if (action === "decline") {
      const typed = (await ctx.ui.input(DECLINE_REASON_TITLE, ""))?.trim();
      if (typed === undefined || typed === "") continue;
      if (!(await ctx.ui.confirm(DECLINE_TITLE, declineMessage(current.title, typed)))) continue;
      reason = typed;
      outcome = await decide(session, "decline it", (src) => decline(current, typed, { src, sleep: session.sleep }));
    } else if (action === "put-up") {
      outcome = await decide(session, "put it up", (src) => putUp(current, { src, sleep: session.sleep }));
    } else {
      continue;
    }

    if (outcome.ok) {
      say(ctx, outcome.text);
      return { text: outcome.text, decided: true };
    }
    if (reason !== undefined) keepReason(ctx, reason);
    say(ctx, outcome.text, "warning");
    if (outcome.changed === undefined) return { text: outcome.text, decided: false };
    item = outcome.changed;
  }
}

/** A reason the person typed is put back in the input box, unless something is already there, so it isn't lost. */
function keepReason(ctx: ExtensionContext, reason: string): void {
  try {
    if (ctx.ui.getEditorText().trim() === "") ctx.ui.setEditorText(reason);
  } catch {}
}

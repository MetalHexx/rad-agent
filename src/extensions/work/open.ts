import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { openInBrowser } from "../../github/browser.js";
import type { GitHubSource } from "../../github/client.js";
import { withGitHub } from "../../team/shared.js";
import { couldntOpenBrowser } from "../../team/words.js";
import type { PanelAction } from "../../tui-components/panel/index.js";
import type { Opened } from "../../work/agent-words.js";
import { accept, decline, submit, type Outcome } from "../../work/decide.js";
import { actionsFor, fetchItem, nextFor, nextOnceRevised, type ActionId, type ItemDetail } from "../../work/item.js";
import type { HandedOver } from "../../work/state.js";
import type { Showing } from "../../work/view.js";
import {
  ACCEPT_TITLE,
  COULDNT_SHOW,
  DECLINE_REASON_TITLE,
  DECLINE_TITLE,
  GONE,
  LABELS,
  NOT_CONNECTED,
  OVERTAKEN,
  acceptMessage,
  declineMessage,
  handedOverWords,
  savedMessage,
} from "../../work/words.js";
import { say } from "../dialogs.js";
import { showItem } from "./screen.js";
import { onTeamRepo, type WorkSession } from "./session.js";

const HANDED_OVER: ReadonlySet<ActionId> = new Set<HandedOver>(["ask", "request-changes", "revise"]);
const isHandedOver = (action: ActionId): action is HandedOver => HANDED_OVER.has(action);

export interface OpenOptions {
  /** The agent just saved it: the panel says so, and what is left to do, or that someone else's save came right after. */
  saved?: "ours" | "overtaken";
  /** Something wasn't done because this is no longer what the person last had on screen: the panel says so, and what changed. */
  refused?: { text: string; lastSeen: ItemDetail };
}

/**
 * The one way an item gets on screen, from `/work` and from the agent's tool. It shows the item, acts on the choice
 * (accept and decline after their questions, submit at once, the rest handed to the agent), and ends with one notice
 * saying what happened. A no returns to the panel. So does a refusal because the item changed: the panel comes back
 * with the new version and says so itself, because it would cover a notice. Never throws.
 */
export async function openItem(session: WorkSession, id: string, ctx: ExtensionContext, o: OpenOptions = {}): Promise<Opened> {
  try {
    return await run(session, id, ctx, o);
  } catch {
    return { kind: "not done", text: COULDNT_SHOW };
  }
}

const offered = (session: WorkSession, item: ItemDetail): PanelAction[] =>
  actionsFor(item)
    .filter((action) => session.agent !== undefined || !isHandedOver(action))
    .map((action) => ({ id: action, label: LABELS[action], ...(action === "github" ? { stays: true } : {}) }));

/** A decision made through GitHub, with a sign-in borrowed for this call; a failure comes back as words. */
async function decide(session: WorkSession, doing: string, fn: (src: GitHubSource) => Promise<Outcome>): Promise<Outcome> {
  const result = await onTeamRepo(session, doing, fn);
  return result.ok ? result.value : { ok: false, text: result.text };
}

const refusedShowing = ({ text, lastSeen }: NonNullable<OpenOptions["refused"]>): Showing => ({ message: { tone: "warn", text }, lastSeen: lastSeen.text });

async function run(session: WorkSession, id: string, ctx: ExtensionContext, o: OpenOptions): Promise<Opened> {
  const notDone = (text: string, level: "warning" | "error" = "warning"): Opened => {
    say(ctx, text, level);
    return { kind: "not done", text };
  };
  const shared = session.shared();
  if (shared === undefined) return notDone(NOT_CONNECTED);
  const fetched = await withGitHub(shared, "look at that intent", (src) => fetchItem(src, id));
  if (!fetched.ok) return notDone(fetched.text, "error");
  if (fetched.value === undefined) return notDone(GONE);

  let item = fetched.value;
  let showing: Showing = {};
  if (o.saved === "ours") showing = { message: { tone: "info", text: savedMessage(item, nextFor(item)) } };
  else if (o.saved === "overtaken") showing = { message: { tone: "warn", text: OVERTAKEN } };
  else if (o.refused !== undefined) showing = refusedShowing(o.refused);
  for (;;) {
    const current = item;
    const shown = await showItem(session, current, ctx, {
      ...showing,
      actions: offered(session, current),
      stay: async () => {
        if (!(await openInBrowser(current.url, session.run))) say(ctx, couldntOpenBrowser(current.url));
      },
    });

    if (shown.kind === "unseen") return shown;
    session.onScreen.set(id, current);
    if (shown.kind === "closed" || shown.id === "close") return { kind: "closed" };
    const action = shown.id as ActionId;

    if (isHandedOver(action) && session.agent !== undefined) {
      await session.agent.handOver(action, current, ctx);
      say(ctx, handedOverWords(action, { author: current.author, next: nextOnceRevised(current) }));
      return { kind: "handed over", action };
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
    } else if (action === "submit") {
      outcome = await decide(session, "submit it", (src) => submit(current, { src, sleep: session.sleep }));
    } else {
      continue;
    }

    if (outcome.ok) {
      say(ctx, outcome.text);
      return { kind: "done", text: outcome.text };
    }
    if (reason !== undefined) keepReason(ctx, reason);
    if (outcome.changed === undefined) return notDone(outcome.text);
    item = outcome.changed;
    showing = refusedShowing({ text: outcome.text, lastSeen: current });
  }
}

/** A reason the person typed is put back in the input box, unless something is already there, so it isn't lost. */
function keepReason(ctx: ExtensionContext, reason: string): void {
  try {
    if (ctx.ui.getEditorText().trim() === "") ctx.ui.setEditorText(reason);
  } catch {}
}

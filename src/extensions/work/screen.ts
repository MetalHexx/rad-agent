import type { ExtensionContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { createPainterForTheme } from "../../tui-components/brand.js";
import { PANEL_OVERLAY_OPTIONS, PLAIN_KIT, createPanelComponent, plainText, type PanelAction, type PanelKey, type TextKit } from "../../tui-components/panel/index.js";
import type { ItemDetail } from "../../work/item.js";
import { viewOf, type Showing } from "../../work/view.js";
import { blockedMessage, linkLine } from "../../work/words.js";
import type { WorkSession } from "./session.js";

/** The most characters of an intent's body that a dialog over RPC carries. */
const MAX_DIALOG_BODY = 4000;

export interface ScreenOptions extends Showing {
  actions: PanelAction[];
  /** Runs an action that leaves the panel open. */
  stay(id: string): Promise<void>;
}

/** What the person did: an action's id, or closed it (Escape included). `unseen`: there is no screen, so nothing was decided. */
export type Shown = { kind: "chose"; id: string } | { kind: "closed" } | { kind: "unseen"; text: string };

type Binding = Parameters<KeybindingsManager["matches"]>[1];

const KEYS: ReadonlyArray<readonly [PanelKey, readonly Binding[]]> = [
  ["up", ["tui.select.up"]],
  ["down", ["tui.select.down"]],
  ["page-up", ["tui.select.pageUp"]],
  ["page-down", ["tui.select.pageDown"]],
  ["top", ["tui.editor.cursorLineStart"]],
  ["bottom", ["tui.editor.cursorLineEnd"]],
  ["left", ["tui.editor.cursorLeft"]],
  ["right", ["tui.editor.cursorRight", "tui.input.tab"]],
  ["choose", ["tui.select.confirm"]],
  ["close", ["tui.select.cancel"]],
];

/** pi's own keybindings decide what a key means, so a person's remapped keys work here too. */
function keyOf(keybindings: Pick<KeybindingsManager, "matches">, data: string): PanelKey | undefined {
  return KEYS.find(([, ids]) => ids.some((id) => keybindings.matches(data, id)))?.[0];
}

async function buildKit(session: WorkSession): Promise<TextKit> {
  try {
    return (await session.textKit()) ?? PLAIN_KIT;
  } catch {
    return PLAIN_KIT;
  }
}

/**
 * Puts the item on screen: in the terminal a panel in an overlay, over RPC a select whose title is the same content as
 * text. With no UI at all nothing is decided and that text comes back as `unseen`. Both texts end with the link.
 */
export async function showItem(session: WorkSession, item: ItemDetail, ctx: ExtensionContext, o: ScreenOptions): Promise<Shown> {
  const content = viewOf(item, session.now(), o);
  const mode = ctx.mode;

  if (mode === "tui") {
    const kit = await buildKit(session);
    const picked = await ctx.ui.custom<string>(
      (tui, theme, keybindings, done) =>
        createPanelComponent(content, o.actions, {
          paint: createPainterForTheme(theme),
          kit,
          // A render can come after the session was replaced, when the terminal can no longer be read.
          rows: () => {
            try {
              return tui.terminal.rows;
            } catch {
              return undefined;
            }
          },
          keyOf: (data) => keyOf(keybindings, data),
          redraw: () => {
            try {
              tui.requestRender();
            } catch {}
          },
          chose: (id) => {
            if (o.actions.find((action) => action.id === id)?.stays === true) o.stay(id).catch(() => {});
            else done(id);
          },
        }),
      { overlay: true, overlayOptions: { ...PANEL_OVERLAY_OPTIONS }, blocked: { kind: "question", message: blockedMessage(item.title) } },
    );
    return picked === undefined || picked === "close" ? { kind: "closed" } : { kind: "chose", id: picked };
  }

  if (mode === "rpc") {
    const title = `${plainText(content, { maxBody: MAX_DIALOG_BODY })}\n\n${linkLine(item.url)}`;
    for (;;) {
      const picked = await ctx.ui.select(
        title,
        o.actions.map((action) => action.label),
      );
      const action = o.actions.find((candidate) => candidate.label === picked);
      if (action === undefined || action.id === "close") return { kind: "closed" };
      if (action.stays !== true) return { kind: "chose", id: action.id };
      await o.stay(action.id);
    }
  }

  return { kind: "unseen", text: `${plainText(content)}\n\n${linkLine(item.url)}` };
}

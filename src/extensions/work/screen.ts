import type { ExtensionContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { createPainterForTheme, detectColorMode } from "../../tui-components/brand.js";
import { PANEL_OVERLAY_OPTIONS, PLAIN_KIT, createPanelComponent, type PanelAction, type PanelContent, type PanelKey } from "../../tui-components/panel/index.js";
import type { ItemDetail } from "../../work/item.js";
import { PANEL_KIND, blockedMessage, dialogTitle, factsLine, panelDocument, unseenText } from "../../work/words.js";
import type { WorkSession } from "./session.js";

export interface ScreenOptions {
  actions: PanelAction[];
  /** Writes the briefing; asked for only where there is a place to show it. Aborted when the panel closes. */
  briefing?: (signal: AbortSignal) => Promise<string[] | undefined>;
  /** Runs an action that leaves the panel open. */
  stay(id: string): Promise<void>;
}

/** What the person did: an action's id, or closed it (Escape included). `unseen`: there is no screen, so nothing was decided. */
export type Shown = { kind: "chose"; id: string } | { kind: "closed" } | { kind: "unseen"; text: string };

export function panelContent(item: ItemDetail, actions: PanelAction[], now: Date): PanelContent {
  return {
    kind: PANEL_KIND,
    title: item.title,
    facts: factsLine({ ...item, ...(item.decided ? { decided: item.decided } : {}) }, now),
    document: panelDocument({
      text: item.text,
      state: item.state,
      url: item.url,
      ...(item.unreadable ? { unreadable: true } : {}),
      ...(item.requestedChanges ? { requestedChanges: item.requestedChanges } : {}),
    }),
    actions,
  };
}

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

async function buildKit(session: WorkSession) {
  try {
    return (await session.textKit({ colour: detectColorMode(session.env) !== "none" })) ?? PLAIN_KIT;
  } catch {
    return PLAIN_KIT;
  }
}

/**
 * Puts the item on screen: in the terminal a panel in an overlay, over RPC a select whose title carries the facts,
 * the document and the link. With no UI at all nothing is decided and the content comes back as `unseen`.
 */
export async function showItem(session: WorkSession, item: ItemDetail, ctx: ExtensionContext, o: ScreenOptions): Promise<Shown> {
  const content = panelContent(item, o.actions, session.now());
  const mode = ctx.mode;

  if (mode === "tui") {
    const kit = await buildKit(session);
    const picked = await ctx.ui.custom<string>(
      (tui, theme, keybindings, done) => {
        const abort = new AbortController();
        const panel = createPanelComponent(content, {
          paint: createPainterForTheme(theme),
          theme,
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
            if (o.actions.find((action) => action.id === id)?.stays === true) {
              o.stay(id).catch(() => {});
              return;
            }
            abort.abort();
            done(id);
          },
        });
        if (o.briefing) {
          panel.setBriefing({ state: "writing" });
          o.briefing(abort.signal).then(
            (points) => {
              if (!abort.signal.aborted) panel.setBriefing(points === undefined ? { state: "failed" } : { state: "ready", points });
            },
            () => {
              if (!abort.signal.aborted) panel.setBriefing({ state: "failed" });
            },
          );
        }
        return {
          render: (width) => panel.render(width),
          handleInput: (data) => panel.handleInput(data),
          invalidate: () => panel.invalidate(),
          dispose: () => abort.abort(),
        };
      },
      { overlay: true, overlayOptions: { ...PANEL_OVERLAY_OPTIONS }, blocked: { kind: "question", message: blockedMessage(item.title) } },
    );
    return picked === undefined || picked === "close" ? { kind: "closed" } : { kind: "chose", id: picked };
  }

  if (mode === "rpc") {
    const title = dialogTitle({ title: content.title, facts: content.facts, document: content.document, url: item.url });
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

  return { kind: "unseen", text: unseenText({ title: content.title, facts: content.facts, document: content.document, url: item.url }) };
}

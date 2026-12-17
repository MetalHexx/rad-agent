import type { Painter } from "../brand.js";
import { createActionBar, type PanelAction } from "./actions.js";
import { briefingLines, type Briefing } from "./briefing.js";
import { createDocumentView } from "./document.js";
import { headLines } from "./facts.js";
import { bottomEdge, createLook, framedRow, oneLine, padTo, topEdge } from "./frame.js";
import type { TextKit } from "./text-kit.js";

export type { PanelAction } from "./actions.js";
export type { Briefing } from "./briefing.js";
export { PLAIN_KIT, type TextKit } from "./text-kit.js";

export interface PanelContent {
  kind: string;
  title: string;
  facts: string;
  /** Markdown that is already safe to draw: the panel does not clean it. */
  document: string;
  actions: PanelAction[];
}

export type PanelKey = "up" | "down" | "page-up" | "page-down" | "top" | "bottom" | "left" | "right" | "choose" | "close";

export interface PanelDeps {
  paint: Painter;
  theme: { fg(color: string, text: string): string; bold(text: string): string };
  kit: TextKit;
  /** The terminal's height, when known. */
  rows: () => number | undefined;
  /** Maps what a key sent to a `PanelKey`; Tab is `right`. */
  keyOf(data: string): PanelKey | undefined;
  redraw(): void;
  /** An action's id, or "close" for Escape. */
  chose(id: string): void;
}

export interface Panel {
  render(width: number): string[];
  handleInput(data: string): void;
  invalidate(): void;
  setBriefing(b: Briefing): void;
}

/** Where pi puts the panel: centred, at most 88 columns, one column clear of the terminal's edges. */
export const PANEL_OVERLAY_OPTIONS = {
  width: 88,
  minWidth: 40,
  anchor: "center",
  margin: 1,
  maxHeight: "95%",
} as const;

const MAX_WIDTH = PANEL_OVERLAY_OPTIONS.width;
const MIN_FRAME_WIDTH = PANEL_OVERLAY_OPTIONS.minWidth;
const MIN_FRAME_ROWS = 18;
const ROWS_WHEN_UNKNOWN = 24;
const MIN_DOCUMENT_ROWS = 3;
/** The last squeeze: with no briefing there is nothing left to give. */
const LAST_LEVEL = 5;

const HINTS = [
  "Up/Down/PgUp/PgDn/Home/End scroll   Left/Right/Tab choose   Enter confirm   Esc close",
  "Up/Down scroll   Left/Right choose   Enter confirm   Esc close",
  "Arrows move   Enter confirm   Esc close",
];

/**
 * A window that shows a title, a few facts, a short briefing, a scrolling document and the actions a person can
 * take. It knows nothing of what the document is for. No action is chosen when it opens. With
 * `paint.mode === "none"` it draws no colour or bold at all; the chosen action is marked `[> Accept <]` in text.
 */
export function createPanelComponent(content: PanelContent, deps: PanelDeps): Panel {
  const { kit } = deps;
  const look = createLook(deps.paint, deps.theme);
  const document = createDocumentView(kit, content.document);
  const bar = createActionBar(content.actions);
  let briefing: Briefing = { state: "none" };
  let finished = false;

  function hintLine(columns: number): string {
    const hint = HINTS.find((text) => kit.width(text) <= columns) ?? oneLine(kit, HINTS[HINTS.length - 1]!, columns);
    return look.dim(hint);
  }

  function moreLine(above: boolean, below: boolean): string {
    const text = above && below ? "(more above) (more below)" : above ? "(more above)" : below ? "(more below)" : "";
    return look.dim(text);
  }

  /** Squeezes level by level (hints, then each point's second line, then all but the first point, then the title, then the briefing) until the document has its rows. */
  function framed(boxWidth: number, height: number): string[] {
    const columns = boxWidth - 4;
    const all = document.lines(columns);
    const actions = bar.layout(look, kit, columns).rows;
    for (let level = 0; level <= LAST_LEVEL; level += 1) {
      const head = headLines(look, kit, content, columns, level >= 4);
      const brief = level >= LAST_LEVEL ? [] : briefingLines(look, kit, briefing, columns, { twoLines: level < 2, allPoints: level < 3 });
      const hints = level < 1 ? [hintLine(columns)] : [];
      const gap = level >= 4 ? 0 : 1;
      const spare = height - (2 + head.length + gap + (brief.length > 0 ? brief.length + gap : 0) + 1 + actions.length + hints.length);
      if (spare < MIN_DOCUMENT_ROWS && level < LAST_LEVEL) continue;

      const view = document.show(columns, Math.min(Math.max(spare, MIN_DOCUMENT_ROWS), Math.max(1, all.length)));
      const blank = gap === 1 ? [""] : [];
      const body = [
        ...head,
        ...blank,
        ...brief,
        ...(brief.length > 0 ? blank : []),
        ...view.lines,
        moreLine(view.above, view.below),
        ...actions,
        ...hints,
      ];
      return [topEdge(look, kit, content.kind, boxWidth), ...body.map((line) => framedRow(look, kit, line, boxWidth)), bottomEdge(look, boxWidth)];
    }
    return [];
  }

  /** Too small for a frame: the title, the document's visible slice and the action row. */
  function bare(boxWidth: number, height: number): string[] {
    const all = document.lines(boxWidth);
    const { rows: actionRows, chosenRow } = bar.layout(look, kit, boxWidth);
    const room = Math.max(1, height - 2);
    const first = actionRows.length <= room ? 0 : Math.min(actionRows.length - room, Math.max(0, chosenRow - room + 1));
    const actions = actionRows.slice(first, first + room);
    const view = document.show(boxWidth, Math.min(Math.max(1, height - 1 - actions.length), Math.max(1, all.length)));
    // Under five rows not all three fit: the title gives way first, then the document; the actions stay.
    return [look.title(oneLine(kit, content.title, boxWidth)), ...view.lines, ...actions].slice(-height).map((line) => padTo(kit, line, boxWidth));
  }

  return {
    render(width) {
      const boxWidth = Math.min(Math.floor(width), MAX_WIDTH);
      if (boxWidth < 1) return [];
      const rows = deps.rows() ?? ROWS_WHEN_UNKNOWN;
      const height = Math.max(1, rows - 2);
      const lines = boxWidth >= MIN_FRAME_WIDTH && rows >= MIN_FRAME_ROWS ? framed(boxWidth, height) : bare(boxWidth, height);
      return lines.map((line) => kit.cut(line, boxWidth));
    },
    handleInput(data) {
      if (finished) return;
      const key = deps.keyOf(data);
      switch (key) {
        case undefined:
          return;
        case "left":
        case "right":
          bar.move(key === "right" ? 1 : -1);
          deps.redraw();
          return;
        case "choose": {
          const action = bar.chosen();
          if (action === undefined) return;
          if (action.stays !== true) finished = true;
          deps.chose(action.id);
          if (action.stays === true) deps.redraw();
          return;
        }
        case "close":
          finished = true;
          deps.chose("close");
          return;
        default:
          document.scroll(key);
          deps.redraw();
      }
    },
    invalidate() {
      document.invalidate();
    },
    setBriefing(next) {
      briefing = next;
      deps.redraw();
    },
  };
}

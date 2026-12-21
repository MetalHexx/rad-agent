import type { Painter } from "../brand.js";
import { createActionBar, type PanelAction } from "./actions.js";
import { drawBody } from "./body.js";
import { MESSAGE_MARKS, type Block, type Message, type PanelContent } from "./content.js";
import { drawFields } from "./fields.js";
import { bottomEdge, filledRow, framedRow, innerColumns, oneLine, rule, topEdge } from "./frame.js";
import { drawLine } from "./lines.js";
import { createLook } from "./look.js";
import { checked } from "./markdown.js";
import { createScroll, type ScrollKey } from "./scroll.js";
import type { TextKit } from "./text-kit.js";

export type { PanelAction } from "./actions.js";
export type { Block, Field, Line, Message, PanelContent, Tone } from "./content.js";
export { plainText } from "./plain.js";
export { PLAIN_KIT, type TextKit } from "./text-kit.js";

export type PanelKey = ScrollKey | "left" | "right" | "choose" | "close";

export interface PanelDeps {
  paint: Painter;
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
}

/**
 * Where pi puts the panel: centred, at most 100 columns, one column and one row clear of the terminal's edges. pi cuts
 * what is taller than `maxHeight` or the room inside the margins off at the bottom, where the buttons are. The panel
 * keeps to the margins itself, so `maxHeight` must never be the smaller of the two.
 */
export const PANEL_OVERLAY_OPTIONS = {
  width: 100,
  minWidth: 40,
  anchor: "center",
  margin: 1,
  maxHeight: "100%",
} as const;

const MAX_WIDTH = PANEL_OVERLAY_OPTIONS.width;
const MIN_FRAME_WIDTH = PANEL_OVERLAY_OPTIONS.minWidth;
const MARGIN_ROWS = 2 * PANEL_OVERLAY_OPTIONS.margin;
const ROWS_WHEN_UNKNOWN = 24;

/**
 * What a framed panel gives up as its window gets shorter: first the blank lines outside the body, then the fields'
 * fixed place. A step is used when it leaves the body `wants` rows, or all of a shorter one.
 */
const STEPS = [
  { spaced: true, fieldsScroll: false, wants: 10 },
  { spaced: false, fieldsScroll: false, wants: 5 },
  { spaced: false, fieldsScroll: true, wants: 3 },
] as const;

/** The content drawn for one number of columns. */
interface Drawn {
  title: string[];
  /** The title cut to one line, for a window with no room for more. */
  shortTitle: string;
  fields: string[];
  message: string[];
  body: string[];
}

/** The parts that have something in them, with a blank line between them. */
const stacked = (...parts: ReadonlyArray<readonly string[]>): string[] => parts.filter((part) => part.length > 0).flatMap((part, i) => (i === 0 ? part : ["", ...part]));

const moreWords = (above: boolean, below: boolean): string => (above && below ? "more above and below" : above ? "more above" : below ? "more below" : "");

/**
 * A window with a title, fields, perhaps a message, a body that scrolls and the actions a person can take. It knows
 * nothing of what it shows. No action is chosen when it opens. With `paint.mode === "none"` it draws no colour, fill
 * or bold at all; the chosen action is marked `[> Accept <]` in text.
 */
export function createPanelComponent(content: PanelContent, actions: readonly PanelAction[], deps: PanelDeps): Panel {
  const { kit } = deps;
  const look = createLook(deps.paint);
  const place = createScroll();
  const bar = createActionBar(actions);
  /** By columns, for the last width only: a window too short for a frame is tried with one first, which takes two. */
  const cache = new Map<number, Drawn>();
  /** What the body says does not depend on its width, so it is checked once. */
  let body: Block[] | undefined;
  let lastWidth: number | undefined;
  let finished = false;

  const drawMessage = ({ tone, text }: Message, columns: number): string[] =>
    drawLine(look, kit, { marker: { text: `${MESSAGE_MARKS[tone]} `, tone, bold: true }, spans: [{ text, tone }] }, columns);

  function drawnAt(columns: number): Drawn {
    const cached = cache.get(columns);
    if (cached !== undefined) return cached;
    const title = (text: string): string[] => drawLine(look, kit, { spans: [{ text, bold: true }] }, columns);
    const drawn = {
      title: title(content.title),
      shortTitle: title(oneLine(kit, content.title, columns))[0]!,
      fields: drawFields(look, kit, content.fields, columns),
      message: content.message === undefined ? [] : drawMessage(content.message, columns),
      body: drawBody(look, kit, (body ??= checked(look, kit, content.body)), columns),
    };
    cache.set(columns, drawn);
    return drawn;
  }

  /** What stands above the body when it scrolls with it. A title that was cut to one line is there whole. */
  const scrolledHead = (drawn: Drawn): string[] => stacked(drawn.title.length > 1 ? drawn.title : [], drawn.fields);

  /** The first of `STEPS` that leaves the body its rows; undefined when none does. */
  function framed(boxWidth: number, height: number): string[] | undefined {
    const columns = innerColumns(boxWidth);
    const drawn = drawnAt(columns);
    const buttons = bar.layout(look, kit, columns).rows;
    for (const step of STEPS) {
      const blank = step.spaced ? [""] : [];
      const lead = step.fieldsScroll ? scrolledHead(drawn) : [];
      const lines = stacked(lead, drawn.body);
      const head = step.fieldsScroll ? [drawn.shortTitle] : stacked(drawn.title, drawn.fields);
      const message = drawn.message.length === 0 ? [] : [...blank, ...drawn.message];
      const above = [...blank, ...head, ...message, ...blank, rule(look, columns), ...blank];
      const below = [...blank, ...buttons, ...blank];
      const room = height - 2 - above.length - blank.length - 1 - below.length;
      if (room < Math.min(step.wants, lines.length)) continue;

      const view = place.show(lines, Math.min(room, lines.length), lines.length - drawn.body.length);
      const inside = [...above, ...view.lines, ...blank, rule(look, columns, moreWords(view.above, view.below)), ...below];
      return [topEdge(look, kit, content.kind, boxWidth), ...inside.map((line) => framedRow(look, kit, line, boxWidth)), bottomEdge(look, boxWidth)];
    }
    return undefined;
  }

  /** Too small for a frame: the title, everything else in one scrolling part, and the buttons, the chosen one in view. */
  function bare(boxWidth: number, height: number): string[] {
    const drawn = drawnAt(boxWidth);
    const { rows: buttonRows, chosenRow } = bar.layout(look, kit, boxWidth);
    const room = Math.max(1, height - 2);
    const first = buttonRows.length <= room ? 0 : Math.min(buttonRows.length - room, Math.max(0, chosenRow - room + 1));
    const buttons = buttonRows.slice(first, first + room);
    const lines = stacked(drawn.message, scrolledHead(drawn), drawn.body);
    const view = place.show(lines, Math.min(Math.max(1, height - 1 - buttons.length), lines.length), lines.length - drawn.body.length);
    // Under three rows not all fit: the title gives way first, then the scrolling part; the buttons stay.
    return [drawn.shortTitle, ...view.lines, ...buttons].slice(-height).map((line) => filledRow(look, kit, line, boxWidth));
  }

  return {
    render(width) {
      const boxWidth = Math.min(Math.floor(width), MAX_WIDTH);
      if (boxWidth < 1) return [];
      if (boxWidth !== lastWidth) cache.clear();
      lastWidth = boxWidth;
      const height = Math.max(1, (deps.rows() ?? ROWS_WHEN_UNKNOWN) - MARGIN_ROWS);
      return (boxWidth >= MIN_FRAME_WIDTH ? framed(boxWidth, height) : undefined) ?? bare(boxWidth, height);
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
          place.move(key);
          deps.redraw();
      }
    },
    invalidate() {
      cache.clear();
    },
  };
}

import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

export interface PanelAction {
  id: string;
  label: string;
  /** The panel stays open after it. */
  stays?: boolean;
}

export interface ActionRow {
  rows: string[];
  /** The row holding the chosen action, or -1. */
  chosenRow: number;
}

export interface ActionBar {
  /** The chosen action. Nothing is chosen when the panel opens, so a stray Enter does nothing. */
  chosen(): PanelAction | undefined;
  move(step: 1 | -1): void;
  layout(look: Look, kit: TextKit, columns: number): ActionRow;
}

const SEPARATOR = "  ";
/** How much wider a button is while it is chosen. The rows are broken as if one always was, so moving along them never changes how many there are. */
const CHOSEN_EXTRA = 2;

export function createActionBar(actions: readonly PanelAction[]): ActionBar {
  let index = -1;
  return {
    chosen: () => actions[index],
    move(step) {
      if (actions.length === 0) return;
      index = index === -1 ? (step === 1 ? 0 : actions.length - 1) : (index + step + actions.length) % actions.length;
    },
    layout(look, kit, columns) {
      const rows: string[] = [];
      let line = "";
      let used = 0;
      let chosenRow = -1;
      actions.forEach((action, i) => {
        const label = action.label.replace(/\s+/g, " ").trim();
        const marked = i === index;
        // The chosen action is told apart by its brackets and arrows, never by colour alone.
        const raw = marked ? `[> ${label} <]` : `[ ${label} ]`;
        const shown = kit.width(raw) > columns ? kit.cut(raw, columns) : raw;
        const width = kit.width(`[ ${label} ]`);
        const text = marked ? look.bold(look.tone("info", shown)) : look.tone("plain", shown);
        if (line !== "" && used + SEPARATOR.length + width + CHOSEN_EXTRA > columns) {
          rows.push(line);
          line = "";
          used = 0;
        }
        if (line !== "") {
          line += SEPARATOR;
          used += SEPARATOR.length;
        }
        line += text;
        used += width;
        if (marked) chosenRow = rows.length;
      });
      if (line !== "") rows.push(line);
      return { rows, chosenRow };
    },
  };
}

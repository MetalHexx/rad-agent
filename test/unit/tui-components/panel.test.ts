import { describe, expect, it, vi } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import { createPanelComponent, type PanelAction, type PanelContent, type PanelKey, type TextKit } from "../../../src/tui-components/panel/index.js";

// A small stand-in for pi's drawing package: ASCII only, Markdown shown as its source.
const ANSI = /\u001b\[[0-9;]*m/g;
const strip = (text: string): string => text.replace(ANSI, "");

function wrap(text: string, columns: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line !== "" && line.length + 1 + word.length <= columns) line += ` ${word}`;
      else {
        if (line !== "") lines.push(line);
        line = word;
        while (line.length > columns) {
          lines.push(line.slice(0, columns));
          line = line.slice(columns);
        }
      }
    }
    lines.push(line);
  }
  return lines;
}

function fakeKit(): TextKit & { markdownCalls: number } {
  const kit = {
    markdownCalls: 0,
    width: (text: string) => strip(text).length,
    cut(text: string, columns: number) {
      let shown = 0;
      return text.split(/(\u001b\[[0-9;]*m)/).map((part, i) => {
        if (i % 2 === 1) return part;
        const kept = part.slice(0, Math.max(0, columns - shown));
        shown += kept.length;
        return kept;
      }).join("");
    },
    wrap,
    markdown(text: string, columns: number) {
      kit.markdownCalls += 1;
      return wrap(text, columns);
    },
  };
  return kit;
}

const KEYS = new Set<string>(["up", "down", "page-up", "page-down", "top", "bottom", "left", "right", "choose", "close"]);
const keyOf = (data: string): PanelKey | undefined => (KEYS.has(data) ? (data as PanelKey) : undefined);

const OWNER: PanelAction[] = [
  { id: "accept", label: "Accept" },
  { id: "request-changes", label: "Request changes" },
  { id: "ask", label: "Ask someone", stays: true },
  { id: "decline", label: "Decline" },
  { id: "github", label: "Open on GitHub", stays: true },
  { id: "close", label: "Close" },
];
const ASKER: PanelAction[] = [
  { id: "revise", label: "Revise" },
  { id: "submit", label: "Submit" },
  { id: "github", label: "Open on GitHub", stays: true },
  { id: "close", label: "Close" },
];
const READER: PanelAction[] = [
  { id: "github", label: "Open on GitHub", stays: true },
  { id: "close", label: "Close" },
];

const paragraphs = (count: number): string => Array.from({ length: count }, (_, i) => `Line ${i + 1} of the document.`).join("\n\n");

function open(
  options: {
    document?: string;
    actions?: PanelAction[];
    rows?: number;
    mode?: "truecolor" | "none";
    title?: string;
    facts?: string;
  } = {},
) {
  const kit = fakeKit();
  const chose = vi.fn<(id: string) => void>();
  const redraw = vi.fn();
  const content: PanelContent = {
    kind: "INTENT",
    title: options.title ?? "Let people export their reports",
    facts: options.facts ?? "Waiting for a product owner to decide. Asked by Sam, 2 days ago. 3 comments.",
    document: options.document ?? paragraphs(3),
    actions: options.actions ?? OWNER,
  };
  const panel = createPanelComponent(content, {
    paint: createPainter(options.mode ?? "truecolor"),
    theme: { fg: (color, text) => `\u001b[2m${text}\u001b[22m`, bold: (text) => `\u001b[1m${text}\u001b[22m` },
    kit,
    rows: () => options.rows ?? 30,
    keyOf,
    redraw,
    chose,
  });
  const press = (...keys: string[]) => keys.forEach((key) => panel.handleInput(key));
  const text = (width = 80): string => strip(panel.render(width).join("\n"));
  return { panel, kit, chose, redraw, press, text };
}

describe("the panel's size", () => {
  const WIDTHS = [30, 40, 60, 88, 120];
  const ROWS = [3, 4, 5, 10, 14, 18, 24, 50];
  for (const [name, document] of [["a short document", paragraphs(1)], ["a long document", paragraphs(120)]] as const) {
    it(`fits every width and height with ${name}`, () => {
      for (const rows of ROWS) {
        for (const width of WIDTHS) {
          const { panel, press } = open({ document, rows });
          for (const keys of [[], ["right"], ["right", "right", "right", "right", "right"], ["bottom"]]) {
            press(...keys);
            const lines = panel.render(width);
            const where = `${width}x${rows} after ${keys.join(",")}`;
            expect(Math.max(0, ...lines.map((line) => strip(line).length)), where).toBeLessThanOrEqual(width);
            expect(lines.length, where).toBeLessThanOrEqual(Math.max(1, rows - 2));
            expect(lines.length, where).toBeGreaterThan(0);
          }
        }
      }
    });
  }

  it("keeps the actions when under five rows leave no room for everything", () => {
    for (const rows of [3, 4, 5]) {
      const { press, text } = open({ rows, document: paragraphs(120) });
      expect(text(60), `${rows} rows`).toContain("[ Accept ]");
      press("right");
      expect(text(60), `${rows} rows`).toContain("[> Accept <]");
    }
  });

  it("draws a frame with the kind in its top edge when there is room, and none under 40 columns or 18 rows", () => {
    const framed = open({ rows: 24 }).panel.render(60);
    expect(strip(framed[0]!)).toMatch(/^╭─ INTENT ─+╮$/);
    expect(strip(framed.at(-1)!)).toMatch(/^╰─+╯$/);
    for (const [width, rows] of [[39, 24], [60, 17]] as const) {
      const bare = open({ rows }).text(width);
      expect(bare).not.toMatch(/[╭╮╰╯│]/);
      expect(bare).toContain("Let people export");
      expect(bare).toContain("[ Accept ]");
    }
  });

  it("gives the document at least three rows when the terminal is short: the hints go first, then the title and the facts are cut", () => {
    const rows = 18;
    const document = Array.from({ length: 60 }, (_, i) => `Row ${i + 1}`).join("\n");
    // Each action takes a row of its own at this width.
    const shown = (count: number): { lines: number; text: string; documentRows: number } => {
      const actions = Array.from({ length: count }, (_, i): PanelAction => ({ id: `a${i}`, label: `An action with a long name ${i}` }));
      const lines = open({ document, rows, actions, title: "A title that is long enough to take all of three lines in a panel as narrow as this one" }).panel.render(40);
      const text = strip(lines.join("\n"));
      return { lines: lines.length, text, documentRows: text.match(/^│ Row \d+/gm)!.length };
    };
    const [roomy, short, tight] = [shown(3), shown(4), shown(6)];
    for (const panel of [roomy, short, tight]) {
      expect(panel.lines).toBe(rows - 2);
      expect(panel.documentRows).toBeGreaterThanOrEqual(3);
    }
    expect(roomy.text).toContain("Esc close");
    expect(short.text).not.toContain("Esc close");
    expect(short.text).toContain("narrow as this one");
    expect(tight.text).not.toContain("Esc close");
    expect(tight.text).not.toContain("narrow as this one");
  });
});

describe("choosing", () => {
  it("does nothing on Enter when the panel opens, and marks no action", () => {
    const { press, chose, text } = open();
    press("choose");
    expect(chose).not.toHaveBeenCalled();
    expect(text()).not.toContain("[>");
  });

  it("moves along the actions, marks the chosen one in text, and chooses it", () => {
    const { press, chose, text } = open();
    press("right");
    expect(text()).toContain("[> Accept <]");
    press("right");
    expect(text()).toContain("[> Request changes <]");
    expect(text()).not.toContain("[> Accept <]");
    press("choose");
    expect(chose).toHaveBeenCalledExactlyOnceWith("request-changes");
  });

  it("wraps around, and Left from nothing goes to the last action", () => {
    const { press, text } = open();
    press("left");
    expect(text()).toContain("[> Close <]");
    press("right");
    expect(text()).toContain("[> Accept <]");
  });

  it("stays open after an action that stays, and takes no more input once it is done", () => {
    const { press, chose, redraw } = open();
    press("right", "right", "right", "choose");
    expect(chose).toHaveBeenLastCalledWith("ask");
    redraw.mockClear();
    press("choose");
    expect(chose).toHaveBeenCalledTimes(2);
    press("left", "choose");
    expect(chose).toHaveBeenLastCalledWith("request-changes");
    press("choose", "choose", "close");
    expect(chose).toHaveBeenCalledTimes(3);
  });

  it("closes on Escape, saying so", () => {
    const { press, chose } = open();
    press("close", "close");
    expect(chose).toHaveBeenCalledExactlyOnceWith("close");
  });

  it("ignores keys it does not know", () => {
    const { press, chose, redraw } = open();
    press("x", "enter?");
    expect(chose).not.toHaveBeenCalled();
    expect(redraw).not.toHaveBeenCalled();
  });

  for (const [who, actions] of [["a product owner", OWNER], ["the person who asked", ASKER], ["someone who can only read", READER]] as const) {
    it(`shows every action for ${who}, narrow or wide`, () => {
      for (const width of [30, 40, 88]) {
        const { text } = open({ actions, rows: 30 });
        const shown = text(width).replace(/[│\s]+/g, " ");
        for (const action of actions) expect(shown, `${width}: ${action.label}`).toContain(action.label.split(" ")[0]!);
      }
    });
  }
});

describe("the document", () => {
  const document = paragraphs(60);

  it("scrolls to both ends and says which way there is more", () => {
    const { press, text } = open({ document, rows: 24 });
    expect(text()).toContain("Line 1 of");
    expect(text()).toContain("(more below)");
    expect(text()).not.toContain("(more above)");
    press("bottom");
    expect(text()).toContain("Line 60 of");
    expect(text()).toContain("(more above)");
    expect(text()).not.toContain("(more below)");
    press("down");
    expect(text()).toContain("Line 60 of");
    press("top");
    expect(text()).toContain("Line 1 of");
    press("up");
    expect(text()).toContain("Line 1 of");
  });

  it("moves a line with Up and Down and a page with Page Up and Page Down", () => {
    const { press, text } = open({ document, rows: 24 });
    const first = (): number => Number(/Line (\d+) of/.exec(text())![1]);
    text();
    press("down");
    const afterDown = first();
    press("page-down");
    const afterPage = first();
    expect(afterPage).toBeGreaterThan(afterDown);
    press("page-up", "up");
    expect(first()).toBeLessThan(afterDown);
  });

  it("draws the document once per width, until it is invalidated", () => {
    const { panel, kit } = open({ document });
    panel.render(60);
    panel.render(60);
    expect(kit.markdownCalls).toBe(1);
    panel.render(50);
    expect(kit.markdownCalls).toBe(2);
    panel.invalidate();
    panel.render(50);
    expect(kit.markdownCalls).toBe(3);
  });

  it("asks for a redraw after a scroll", () => {
    const { press, redraw } = open({ document });
    press("down");
    expect(redraw).toHaveBeenCalled();
  });
});

describe("with no colour", () => {
  it("draws no escape codes at all, and the chosen action can still be told apart", () => {
    const { panel, press } = open({ mode: "none", document: paragraphs(3) });
    press("right");
    const lines = panel.render(70);
    expect(lines.join("\n")).not.toContain("\u001b");
    expect(lines.join("\n")).toContain("[> Accept <]");
    expect(lines.join("\n")).toContain("[ Request changes ]");
  });

  it("uses colour and bold when there is colour", () => {
    const { panel, press } = open();
    press("right");
    expect(panel.render(70).join("\n")).toContain("\u001b[");
  });
});

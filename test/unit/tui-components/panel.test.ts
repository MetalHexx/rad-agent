import { describe, expect, it, vi } from "vitest";
import { BRAND, createPainter, hexToRgb, type BrandRole } from "../../../src/tui-components/brand.js";
import {
  PANEL_OVERLAY_OPTIONS,
  PLAIN_KIT,
  createPanelComponent,
  type Message,
  type PanelAction,
  type PanelContent,
  type PanelKey,
  type TextKit,
} from "../../../src/tui-components/panel/index.js";
import { cellsOf, type Cell } from "../../support/cells.js";
import { stripAnsi } from "../extensions/fake-pi.js";

const KEYS = new Set<string>(["up", "down", "page-up", "page-down", "top", "bottom", "left", "right", "choose", "close"]);
const keyOf = (data: string): PanelKey | undefined => (KEYS.has(data) ? (data as PanelKey) : undefined);

const OWNER: PanelAction[] = [
  { id: "accept", label: "Accept" },
  { id: "request-changes", label: "Request changes" },
  { id: "ask", label: "Ask Agent" },
  { id: "decline", label: "Decline" },
  { id: "github", label: "Open on GitHub", stays: true },
  { id: "close", label: "Close" },
];
const READER: PanelAction[] = OWNER.slice(-2);

const TITLE = "Let people export their reports";
const LONG_TITLE = "A title that is long enough to take more than one line in a panel that is as narrow as this one";
const FIELDS: PanelContent["fields"] = [
  { label: "Status", value: "Waiting for you", tone: "info" },
  { label: "Started", value: "2026-12-16" },
  { label: "Asked by", value: "erin-ng" },
  { label: "Updated", value: "2 hours ago" },
];
const SAVED: Message = { tone: "info", text: "Saved. Dana hasn't been asked to look again." };

/** A body of `count` lines that say which one they are. */
const rowsOf = (count: number): PanelContent["body"] => [{ kind: "lines", lines: Array.from({ length: count }, (_, i) => ({ spans: [{ text: `Row ${i + 1}.` }] })) }];

interface Options extends Partial<PanelContent> {
  actions?: PanelAction[];
  rows?: number;
  mode?: "truecolor" | "none";
  kit?: TextKit;
}

function open({ actions = OWNER, rows = 40, mode = "truecolor", kit = PLAIN_KIT, ...content }: Options = {}) {
  const terminal = { rows };
  const chose = vi.fn<(id: string) => void>();
  const redraw = vi.fn();
  const panel = createPanelComponent({ kind: "Report", title: TITLE, fields: FIELDS, body: rowsOf(3), ...content }, actions, {
    paint: createPainter(mode),
    kit,
    rows: () => terminal.rows,
    keyOf,
    redraw,
    chose,
  });
  const press = (...keys: string[]) => keys.forEach((key) => panel.handleInput(key));
  const lines = (width = 100): string[] => panel.render(width).map(stripAnsi);
  const text = (width = 100): string => lines(width).join("\n");
  /** The numbers of the body's rows in view. */
  const inView = (width = 100): number[] => [...text(width).matchAll(/Row (\d+)\./g)].map((match) => Number(match[1]));
  return { panel, terminal, chose, redraw, press, lines, text, inView };
}

const isFramed = (lines: readonly string[]): boolean => stripAnsi(lines[0] ?? "").startsWith("\u256d");
/** The lines without the frame and the padding inside it. */
const inside = (lines: readonly string[]): string[] => lines.slice(1, -1).map((line) => line.slice(3, -3).trimEnd());
const rgb = (role: BrandRole): string => `2;${hexToRgb(BRAND.colors[role]).join(";")}`;

describe("the panel's layout", () => {
  const RULE = "\u2500".repeat(94);
  const BUTTONS = "[ Accept ]  [ Request changes ]  [ Ask Agent ]  [ Decline ]  [ Open on GitHub ]  [ Close ]";

  it("has the title, the fields, the message, the body and the buttons, in a frame and with room around each", () => {
    const lines = open({ message: SAVED }).lines();
    expect(lines[0]).toMatch(/^\u256d\u2500 Report \u2500+\u256e$/);
    expect(lines.at(-1)).toMatch(/^\u2570\u2500+\u256f$/);
    expect(inside(lines)).toEqual([
      "",
      TITLE,
      "",
      expect.stringMatching(/^Status {4}Waiting for you {2,}Started {3}2026-12-16$/),
      expect.stringMatching(/^Asked by {2}erin-ng {2,}Updated {3}2 hours ago$/),
      "",
      "> Saved. Dana hasn't been asked to look again.",
      "",
      RULE,
      "",
      "Row 1.",
      "Row 2.",
      "Row 3.",
      "",
      RULE,
      "",
      BUTTONS,
      "",
    ]);
  });

  it("leaves nothing in place of a message or fields that aren't there", () => {
    expect(inside(open({ fields: [] }).lines()).slice(0, 5)).toEqual(["", TITLE, "", RULE, ""]);
  });

  it("gives up the blank lines around the body in a shorter window, all but the one under the title", () => {
    const { lines, inView } = open({ body: rowsOf(50), rows: 24, message: SAVED });
    expect(inside(lines()).slice(0, 7)).toEqual([TITLE, "", expect.stringMatching(/^Status/), expect.stringMatching(/^Asked by/), "> Saved. Dana hasn't been asked to look again.", RULE, "Row 1."]);
    expect(inside(lines()).slice(-2)).toEqual([expect.stringMatching(/more below/), BUTTONS]);
    expect(inView()).toHaveLength(12);
  });

  it("then lets the fields scroll with the body, under a title of one line that is whole at the top of what scrolls", () => {
    const { lines, press, text } = open({ body: rowsOf(50), rows: 14, title: LONG_TITLE, actions: READER, message: SAVED });
    const shown = inside(lines(60));
    expect(shown.slice(0, 7)).toEqual([
      "A title that is long enough to take more than one l...",
      "> Saved. Dana hasn't been asked to look again.",
      "\u2500".repeat(54),
      "A title that is long enough to take more than one line",
      "in a panel that is as narrow as this one",
      "",
      "Status    Waiting for you",
    ]);
    press("page-down", "page-down");
    expect(text(60)).not.toContain("Status");
    expect(text(60)).toContain("Saved.");
  });

  it("chooses by the rows the body gets, not by the window: more fields need a taller one", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ label: `Field ${i}`, value: "x" }));
    const spaced = (fields: PanelContent["fields"], rows: number): boolean => inside(open({ fields, rows, body: rowsOf(50) }).lines())[0] === "";
    expect(spaced(FIELDS, 27)).toBe(true);
    expect(spaced(FIELDS, 26)).toBe(false);
    expect(spaced(many, 34)).toBe(false);
    expect(spaced(many, 35)).toBe(true);
  });

  it("keeps the blank lines in a short window when all of a short body fits", () => {
    expect(inside(open({ rows: 20 }).lines())[0]).toBe("");
  });

  it("frames a window of 12 rows with one row of buttons, and says there is more on the lower rule", () => {
    const { lines, press } = open({ rows: 12, body: rowsOf(30) });
    const hint = (): string => inside(lines()).at(-2)!;
    expect(isFramed(lines())).toBe(true);
    expect(hint()).toMatch(/^\u2500+ more below \u2500\u2500$/);
    press("down");
    expect(hint()).toMatch(/^\u2500+ more above and below \u2500\u2500$/);
    press("bottom");
    expect(hint()).toMatch(/^\u2500+ more above \u2500\u2500$/);
    expect(inside(open().lines()).filter((line) => line === RULE)).toHaveLength(2);
  });

  it("has no frame when the body would get fewer than three rows, or under 40 columns, and the message is then first in what scrolls", () => {
    for (const [width, rows] of [[39, 40], [100, 9]] as const) {
      const lines = open({ rows, body: rowsOf(50), message: SAVED }).lines(width);
      expect(isFramed(lines)).toBe(false);
      expect(lines[0]!.trim()).toBe(TITLE);
      expect(lines[1]!.trim()).toMatch(/^> Saved\. Dana hasn't been/);
      expect(lines.join("\n")).toContain("[ Accept ]");
    }
  });
});

describe("the panel's size", () => {
  const EVERY_WIDTH = Array.from({ length: 91 }, (_, i) => 30 + i);
  // The layout is the same with colour, and painting takes most of the time: every fourth width does, and the ones where something changes.
  const SOME_WIDTHS = EVERY_WIDTH.filter((width) => width % 4 === 0 || [30, 39, 69, 70, 99, 101].includes(width));
  /** What a line looks like, worked out once however many sizes it shows up in. */
  const checked = new Map<string, { width: number; filled: boolean; painted: boolean }>();
  const look = (line: string) => {
    let seen = checked.get(line);
    if (seen === undefined) {
      const cells = cellsOf(line);
      seen = { width: cells.length, filled: cells.every((cell) => cell.bg === rgb("panel")), painted: cells.every((cell) => cell.fg !== "" || cell.char === " ") };
      checked.set(line, seen);
    }
    return seen;
  };

  it.each([
    ["none", EVERY_WIDTH],
    ["truecolor", SOME_WIDTHS],
  ] as const)("fits every window from 3 to 100 rows and 30 to 120 columns whole, with everything in its place (%s)", { timeout: 30_000 }, (mode, widths) => {
    const wrong: string[] = [];
    const sizes = { framed: 0, bare: 0 };
    for (const width of widths) {
      const { panel, terminal, press } = open({ mode, body: rowsOf(120), message: SAVED, title: LONG_TITLE });
      const box = Math.min(width, PANEL_OVERLAY_OPTIONS.width);
      for (let rows = 3; rows <= 100; rows += 1) {
        terminal.rows = rows;
        press("right");
        const lines = panel.render(width);
        const plain = lines.map(stripAnsi);
        const text = plain.join("\n");
        const framed = isFramed(lines);
        sizes[framed ? "framed" : "bare"] += 1;
        const check = (what: string, ok: boolean): void => void (ok || wrong.push(`${width}x${rows}: ${what}`));
        check("too tall", lines.length <= rows - 2 && lines.length > 0);
        check("not the box's width", plain.every((line) => line.length === box));
        check("the chosen button is missing", /\[> .+ <\]/.test(text));
        if (mode === "none") check("codes without colour", lines.every((line) => !line.includes("\u001b")));
        else check("a gap in the fill, or text in the terminal's own colour", lines.every((line) => look(line).filled && look(line).painted));
        if (!framed) continue;
        check("the frame is not whole", /^\u256d.*\u256e$/.test(plain[0]!) && /^\u2570.*\u256f$/.test(plain.at(-1)!) && plain.slice(1, -1).every((line) => /^\u2502.*\u2502$/.test(line)));
        check("a button is missing", OWNER.every(({ label }) => text.includes(label)));
        check("the message is missing", text.includes("> Saved."));
        const isRule = (line: string): boolean => /^\u2502 {2}\u2500/.test(line);
        check("the body has under three rows", plain.findLastIndex(isRule) - plain.findIndex(isRule) > 3);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(sizes.framed).toBeGreaterThan(widths.length * 75);
    expect(sizes.bare).toBeGreaterThan(widths.length * 5);
  });

  it("keeps the chosen button in view when under five rows leave no room for everything", () => {
    for (const rows of [3, 4, 5]) {
      const { press, text } = open({ rows, body: rowsOf(120) });
      expect(text(60), `${rows} rows`).toContain("[ Accept ]");
      for (const { label } of OWNER) {
        press("right");
        expect(text(60), `${rows} rows`).toContain(`[> ${label} <]`);
      }
    }
  });

  it("is only as tall as its text needs", () => {
    expect(open({ rows: 100 }).lines()).toHaveLength(18);
  });

  it("never changes its rows as the person moves along the buttons", () => {
    for (let width = 40; width <= 100; width += 1) {
      const { press, lines } = open({ rows: 24, body: rowsOf(50) });
      const buttonRows = (): number => lines(width).filter((line) => line.includes("[")).length;
      const before = buttonRows();
      for (let i = 0; i < OWNER.length; i += 1) {
        press("right");
        expect(buttonRows(), `${width} columns`).toBe(before);
      }
    }
  });
});

describe("the panel's colours", () => {
  const cells = (lines: readonly string[], text: string): Cell[] => {
    const line = cellsOf(lines.find((candidate) => stripAnsi(candidate).includes(text))!);
    const at = line.map((cell) => cell.char).join("").indexOf(text);
    return line.slice(at, at + text.length);
  };

  it("are the brand's: each piece in its own, bold where it matters", () => {
    const { panel, press } = open({ message: { tone: "warn", text: "Not accepted." } });
    press("right");
    const lines = panel.render(100);
    const expected: Array<[string, BrandRole, boolean]> = [
      ["\u256d", "secondary", false],
      ["Report", "accent", true],
      [TITLE, "text", true],
      ["Waiting for you", "highlight", true],
      ["2026-12-16", "text", false],
      ["Not accepted.", "accent", false],
      ["Row 1.", "text", false],
      ["[> Accept <]", "highlight", true],
      ["[ Decline ]", "text", false],
    ];
    for (const [text, role, bold] of expected) expect(new Set(cells(lines, text).filter((cell) => cell.char !== " ").map((cell) => `${cell.fg} ${cell.bold}`)), text).toEqual(new Set([`${rgb(role)} ${bold}`]));
  });

  it("are never the only sign: without them the message and the chosen button have their marks", () => {
    const { text, press } = open({ mode: "none", message: { tone: "warn", text: "Not accepted." } });
    press("right");
    expect(text()).toContain("! Not accepted.");
    expect(text()).toContain("[> Accept <]");
    expect(text()).toContain("[ Decline ]");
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
    press("left", "left", "choose");
    expect(chose).toHaveBeenLastCalledWith("github");
    redraw.mockClear();
    press("choose");
    expect(chose).toHaveBeenCalledTimes(2);
    press("left", "choose");
    expect(chose).toHaveBeenLastCalledWith("decline");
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
});

describe("scrolling", () => {
  it("moves a line, a page and to both ends, and asks for a redraw", () => {
    const { press, inView, redraw } = open({ body: rowsOf(60), rows: 24 });
    const page = inView().length;
    expect(inView()[0]).toBe(1);
    press("down");
    expect(redraw).toHaveBeenCalled();
    expect(inView()[0]).toBe(2);
    press("page-down");
    expect(inView()[0]).toBe(1 + page);
    press("page-up", "up");
    expect(inView()[0]).toBe(1);
    press("bottom");
    expect(inView().at(-1)).toBe(60);
    press("down");
    expect(inView().at(-1)).toBe(60);
    press("up");
    expect(inView().at(-1)).toBe(59);
    press("top");
    expect(inView()[0]).toBe(1);
  });

  it("goes to the end when that is asked for before the first draw", () => {
    const { press, inView } = open({ body: rowsOf(60), rows: 24 });
    press("bottom");
    expect(inView().at(-1)).toBe(60);
  });

  it("keeps its place when the window gets so short that the fields join what scrolls, and back", () => {
    const { press, inView, terminal } = open({ body: rowsOf(60), rows: 24 });
    inView();
    press("page-down", "page-down");
    const [first] = inView();
    terminal.rows = 12;
    expect(inView()[0]).toBe(first);
    terminal.rows = 24;
    expect(inView()[0]).toBe(first);
  });

  it("draws the body once per width, until it is invalidated", () => {
    const markdown = vi.fn(PLAIN_KIT.markdown);
    const { panel, press } = open({ body: [{ kind: "markdown", text: "Some text." }], kit: { ...PLAIN_KIT, markdown } });
    panel.render(60);
    press("down");
    panel.render(60);
    // The first call is the check that nothing is left out, which no width changes.
    expect(markdown).toHaveBeenCalledTimes(1 + 1);
    panel.render(50);
    expect(markdown).toHaveBeenCalledTimes(1 + 2);
    panel.invalidate();
    panel.render(50);
    expect(markdown).toHaveBeenCalledTimes(1 + 3);
  });

  it("draws the body no more than twice where a frame is tried and there is no room for it", () => {
    const markdown = vi.fn(PLAIN_KIT.markdown);
    const { panel, press } = open({ rows: 8, body: [{ kind: "markdown", text: "Some text." }], kit: { ...PLAIN_KIT, markdown } });
    for (let i = 0; i < 5; i += 1) {
      press("right");
      panel.render(60);
    }
    expect(markdown).toHaveBeenCalledTimes(1 + 2);
  });
});

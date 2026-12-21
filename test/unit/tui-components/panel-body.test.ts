import { describe, expect, it, vi } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import { drawBody } from "../../../src/tui-components/panel/body.js";
import type { Block, Line } from "../../../src/tui-components/panel/index.js";
import { createLook } from "../../../src/tui-components/panel/look.js";
import { checked } from "../../../src/tui-components/panel/markdown.js";
import { PLAIN_KIT, type TextKit } from "../../../src/tui-components/panel/text-kit.js";
import { cellsOf } from "../../support/cells.js";
import { stripAnsi } from "../extensions/fake-pi.js";

const look = createLook(createPainter("none"));
const draw = (blocks: Block[], columns = 40): string[] => drawBody(look, PLAIN_KIT, blocks, columns);

const heading = (text: string): Block => ({ kind: "heading", text });
const lines = (...drawn: Line[]): Block => ({ kind: "lines", lines: drawn });
const say = (text: string): Block => lines({ spans: [{ text }] });
const markdown = (text: string): Block => ({ kind: "markdown", text });
const RULE: Block = { kind: "rule" };
const DASHES = "\u2500".repeat(40);

describe("the space between the panel's blocks", () => {
  it("is one line, two before a heading or Markdown, and one after a heading", () => {
    expect(draw([say("a"), say("b"), heading("H"), say("c"), markdown("d"), heading("I"), markdown("e")])).toEqual(["a", "", "b", "", "", "H", "", "c", "", "", "d", "", "", "I", "", "e"]);
  });

  it("is one line on each side of a rule, and none before the first block", () => {
    expect(draw([markdown("a"), RULE, heading("H"), say("b"), RULE, markdown("c")])).toEqual(["a", "", DASHES, "", "H", "", "b", "", DASHES, "", "c"]);
    expect(draw([heading("H")])).toEqual(["H"]);
  });

  it("is the panel's to give: blank lines around Markdown don't count, and a block with nothing in it takes none", () => {
    expect(draw([say("a"), markdown("\n\n  \nb\n\nc\n\n\n"), lines(), markdown(" \n"), say("d")])).toEqual(["a", "", "", "b", "", "c", "", "d"]);
    expect(draw([])).toEqual([]);
  });
});

describe("a block of lines", () => {
  it("wraps each line under its own text, not under its marker, and moves it in by its indent", () => {
    const text = "Name who tests it and say how.";
    expect(draw([lines({ marker: { text: "1. " }, spans: [{ text }] }, { indent: 4, marker: { text: "- " }, spans: [{ text }] }, { indent: 2, spans: [{ text }] })], 20)).toEqual([
      "1. Name who tests it",
      "   and say how.",
      "    - Name who tests",
      "      it and say",
      "      how.",
      "  Name who tests it",
      "  and say how.",
    ]);
  });

  it("gives a marker that takes more than half the room rows of its own", () => {
    expect(draw([lines({ marker: { text: "A long marker  " }, spans: [{ text: "text" }] })], 20)).toEqual(["A long marker", "  text"]);
  });

  it("keeps its text and its width at any width, wide characters and long words included", () => {
    const text = `\u65e5\u672c\u8a9e \ud83d\ude80 ${"x".repeat(50)} end`;
    for (const columns of [3, 7, 20, 94]) {
      const drawn = draw([lines({ indent: 60, marker: { text: "1. " }, spans: [{ text: "First " }, { text }] })], columns);
      expect(drawn.join("").replace(/\s/g, "")).toBe(`1.First${text.replace(/\s/g, "")}`);
      expect(Math.max(...drawn.map((line) => PLAIN_KIT.width(line)))).toBeLessThanOrEqual(columns);
    }
  });

  it("paints every span in its own tone on every row it reaches", () => {
    const paint = createPainter("truecolor");
    const drawn = drawBody(createLook(paint), PLAIN_KIT, [lines({ marker: { text: "- ", tone: "warn" }, spans: [{ text: "erin-ng", tone: "info", bold: true }, { text: "  said that this is  ", tone: "quiet" }, { text: "fine by all" }] })], 14);
    expect(drawn.map(stripAnsi)).toEqual(["- erin-ng said", "  that this is", "  fine by all"]);
    const painted = (sample: string) => cellsOf(sample)[0]!.fg;
    const tones: Record<string, string> = { [painted(paint.fg("accent", "x"))]: "w", [painted(paint.fg("highlight", "x"))]: "i", [painted(paint.quiet("x"))]: "q", [painted(paint.fg("text", "x"))]: "p" };
    const drawnTones = drawn.map((line) => cellsOf(line).map((cell) => (cell.char === " " ? " " : tones[cell.fg])).join(""));
    expect(drawnTones).toEqual(["w iiiiiii qqqq", "  qqqq qqqq qq", "  pppp pp ppp"]);
    expect(cellsOf(drawn[0]!).filter((cell) => cell.bold).map((cell) => cell.char).join("").trim()).toBe("erin-ng");
  });
});

describe("Markdown that would not say all that was written", () => {
  /** Draws like the plain kit, after `change` did something to the text. */
  const kitThat = (change: (text: string) => string): TextKit => ({ ...PLAIN_KIT, markdown: (text, columns, styles) => PLAIN_KIT.markdown(change(text), columns, styles) });
  const drawn = (text: string, change: (text: string) => string, columns = 40): string[] => {
    const kit = kitThat(change);
    return drawBody(look, kit, checked(look, kit, [markdown(text)]), columns);
  };
  /** Whether a text is shown as its source, when it would be drawn as `as`. */
  const isSource = (text: string, as: string): boolean => (checked(look, kitThat(() => as), [markdown(text)])[0] as { asSource?: true }).asSource === true;
  const source = '\n# Terms\n\n  - See [the terms](https://x.test "not agreed yet") first\n\n';

  it.each<[string, (text: string) => string]>([
    ["leaves words out", (text) => text.replace(/ "[^"]*"/, "")],
    ["changes their order", (text) => text.replace("not agreed", "agreed not")],
    ["adds some", (text) => `${text} Approved.`],
    ["counts anew", (text) => text.replace("yet", "1")],
  ])("is shown as its source when drawing it %s", (_what, change) => {
    expect(drawn(source, change)).toEqual(["# Terms", "", '  - See [the terms](https://x.test "not', "  agreed yet\") first"]);
  });

  it("is drawn when only its marks go", () => {
    expect(drawn("# Terms\n\n**Not** agreed, see [x.test](x.test)", (text) => text.replace(/[#*]|\(.*?\)/g, "").trim())).toEqual(["Terms", "", "Not agreed, see [x.test]"]);
  });

  it("is shown as its source when a number would read as another, but not for a mark gone between letters", () => {
    expect(isSource("At most 1*0*0 a day", "At most 100 a day")).toBe(true);
    expect(isSource("At most 1.5 or 2-3", "At most 1.5 or 2-3")).toBe(false);
    expect(isSource("The **intent**s", "The intents")).toBe(false);
    expect(isSource("C:\\_private", "C:_private")).toBe(true);
  });

  it("is drawn when all that is added or left out is an address that is there already", () => {
    expect(isSource("See www.x.test for more", "See www.x.test (http://www.x.test) for more")).toBe(false);
    expect(isSource("See www.x.test for more", "See www.x.test (http://www.y.test) for more")).toBe(true);
    expect(isSource("[a@x.test](mailto:a@x.test) and `[b](b)`", "a@x.test and [b](b)")).toBe(false);
  });

  it("is never drawn when it was made to be slow", () => {
    const [drawing, same] = [vi.fn(PLAIN_KIT.markdown), (text: string) => checked(look, { ...PLAIN_KIT, markdown: drawing }, [markdown(text)])];
    const slow = [">".repeat(400) + " a", "> - ".repeat(60) + "a", "1. > ".repeat(20) + "a", "*a ".repeat(1500), `Text\n\n${"__a ".repeat(600)}`, "word ".repeat(12_000)];
    for (const text of slow) expect(same(text)).toEqual([{ kind: "markdown", text, asSource: true }]);
    expect(drawing).not.toHaveBeenCalled();
    const fine = ["> > > a", "-".repeat(80), "- - -", "- **Label**: text\n".repeat(200), "  ".repeat(30) + "- a", `${"*a* ".repeat(400)}\n\n`.repeat(4)];
    for (const text of fine) expect(same(text)).toEqual([{ kind: "markdown", text }]);
  });

  it("is judged by all of it, however narrow the panel is", () => {
    const late = (text: string): string => text.replace(" at the very end", "");
    expect(drawn("One line that says something at the very end", late, 12).join(" ")).toBe("One line that says something at the very end");
  });
});

describe("how the panel paints Markdown", () => {
  const { markdown: styles } = createLook(createPainter("truecolor"));

  it("is plain without colour, but struck-out text keeps its marks", () => {
    const text = "not this";
    for (const [name, style] of Object.entries(look.markdown)) expect(style(text), name).toBe(name === "strikethrough" ? "~~not this~~" : text);
  });

  it("keeps the marks around struck-out text with colour too, for a terminal that draws no line through it", () => {
    expect(stripAnsi(styles.strikethrough("not this"))).toBe("~~not this~~");
  });

  it("ends what a wrapped line leaves on, so it doesn't reach the frame", () => {
    const row = createLook(createPainter("truecolor")).drawn("\u001b[1m\u001b[3mhalf of a bold sentence");
    expect(row).toMatch(/\u001b\[0m(?:\u001b\[38;[\d;]*m)?\u001b\[39m$/);
  });
});

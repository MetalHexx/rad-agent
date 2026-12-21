import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRAND, hexToRgb } from "../../src/tui-components/brand.js";
import { visibleDocument } from "../../src/work/text.js";
import { cellsOf } from "../support/cells.js";
import { REPO_ROOT } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";

const run = promisify(execFile);

/** The compiled `dist/`, in the dev build or inside a packaged one. */
function compiledDist(): string {
  const buildDir = process.env.RAD_AGENT_BUILD_DIR;
  return buildDir ? join(buildDir, "app", "dist") : join(REPO_ROOT, "dist");
}

const WIDTH = 60;

const MARKERS = {
  heading: "MarkHeading",
  list: "MarkList",
  tableHeader: "MarkTableHeader",
  tableCell: "MarkTableCell",
  quote: "MarkQuote",
  inlineCode: "MarkInline",
  codeBlock: "MarkBlock",
  codeInfo: "MarkInfo",
  linkText: "MarkLinkText",
  linkAddress: "MarkLinkAddress",
  linkTitle: "MarkLinkTitle",
  imageDescription: "MarkImageAlt",
  imageAddress: "MarkImageAddress",
  htmlTag: "MarkTag",
  htmlComment: "MarkComment",
  struck: "MarkStruck",
  wrappedBold: "MarkWrapped",
  wrappedCell: "MarkCellEnd",
};

const DOCUMENT = [
  `# ${MARKERS.heading}`,
  "",
  `- ${MARKERS.list} first`,
  "- second",
  "",
  `| ${MARKERS.tableHeader} | b |`,
  "|---|---|",
  `| ${MARKERS.tableCell} | x |`,
  "",
  `> ${MARKERS.quote}`,
  "",
  `Some \`${MARKERS.inlineCode}\` code.`,
  "",
  `~~${MARKERS.struck}~~ is not wanted.`,
  "",
  `\`\`\`${MARKERS.codeInfo}`,
  MARKERS.codeBlock,
  "```",
  "",
  `[${MARKERS.linkText}](https://example.com/${MARKERS.linkAddress} "${MARKERS.linkTitle}")`,
  "",
  `![${MARKERS.imageDescription}](https://example.com/${MARKERS.imageAddress})`,
  "",
  `<${MARKERS.htmlTag}>shown</${MARKERS.htmlTag}>`,
  "",
  `<!-- ${MARKERS.htmlComment} -->`,
  "",
  "Wide: \u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8 \ud55c\uae00 \ud83d\ude80 end",
  "",
  `**Bold *and italic* text that goes on for longer than a row is wide, so that both are still on where it wraps, ${MARKERS.wrappedBold}**.`,
  "",
  `> A quote with **bold** and \`code\` that also goes on for longer than a row is wide, whatever the window it is in.`,
  "",
  "| Name | What it says |",
  "|---|---|",
  `| **one** | A cell that is too long for its column and wraps in it, with \`code\` and **bold words that wrap as well** ${MARKERS.wrappedCell} |`,
  "",
  "```",
  "a line of code that is too long for the panel and cannot be broken anywhere sensible ".repeat(2).trim().replaceAll(" ", "_"),
  "```",
].join("\n");

interface Report {
  tuiLoadedBeforeKit: boolean;
  tuiLoadedAfterKit: boolean;
  kitAgain: boolean;
  width: { wide: number; coloured: number };
  cut: string;
  plain: string[];
  colour: string[];
  tooWide: number;
}

describe("the text kit against real pi", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await createSandbox();
  });
  afterEach(async () => {
    await sandbox.dispose();
  });

  async function probe(): Promise<Report> {
    const dist = compiledDist();
    const file = join(sandbox.root, "text-kit-probe.mjs");
    const from = (...path: string[]): string => JSON.stringify(pathToFileURL(join(dist, ...path)).href);
    await writeFile(
      file,
      `import { registerHooks } from "node:module";
const urls = [];
registerHooks({ resolve(specifier, context, next) { const result = next(specifier, context); urls.push(result.url); return result; } });
const loadedTui = () => urls.some((url) => url.includes("/@earendil-works/pi-tui/"));
const { loadPi } = await import(${from("host", "pi-runtime.js")});
const { visibleDocument } = await import(${from("work", "text.js")});
const { createPainter } = await import(${from("tui-components", "brand.js")});
const { createLook } = await import(${from("tui-components", "panel", "look.js")});
const pi = await loadPi();
const tuiLoadedBeforeKit = loadedTui();
const kit = await pi.textKit();
const tuiLoadedAfterKit = loadedTui();
const text = visibleDocument(${JSON.stringify(DOCUMENT)});
const drawn = (mode) => [...kit.markdown(text, ${WIDTH}, createLook(createPainter(mode)).markdown)];
const [plain, colour] = [drawn("none"), drawn("truecolor")];
console.log(JSON.stringify({
  tuiLoadedBeforeKit,
  tuiLoadedAfterKit,
  kitAgain: (await pi.textKit()) !== undefined,
  width: { wide: kit.width("\\u65e5\\u672c"), coloured: kit.width("\\u001b[31mred\\u001b[39m") },
  cut: kit.cut("\\u001b[31mabcdef\\u001b[39m", 3),
  plain,
  colour,
  tooWide: [...plain, ...colour].filter((line) => kit.width(line) > ${WIDTH}).length,
}));
`,
    );
    const { stdout } = await run(process.execPath, [file], { cwd: sandbox.root, env: { ...process.env, NO_COLOR: "", FORCE_COLOR: "1" } });
    return JSON.parse(stdout.trim().split("\n").at(-1)!) as Report;
  }

  it("loads pi's drawing package only when the kit is asked for, and draws within the width", async () => {
    const report = await probe();
    expect(report.tuiLoadedBeforeKit).toBe(false);
    expect(report.tuiLoadedAfterKit).toBe(true);
    expect(report.kitAgain).toBe(true);
    expect(report.width).toEqual({ wide: 4, coloured: 3 });
    expect(report.cut.startsWith("\u001b[31mabc")).toBe(true);
    expect(report.cut).not.toContain("d");
    expect(report.tooWide).toBe(0);
  });

  it("draws a heading, a list, wide characters, and a link with its address showing", async () => {
    const { plain } = await probe();
    const text = plain.join("\n");
    expect(text).toContain(MARKERS.heading);
    expect(text).toMatch(new RegExp(`^- ${MARKERS.list}`, "m"));
    expect(text).toContain("\u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8");
    expect(text).toContain(`${MARKERS.linkText} (https://example.com/${MARKERS.linkAddress})`);
    // pi ends a wrapped cell of a table with a reset, colour or not. The panel takes it out (below).
    expect(text.replaceAll("\u001b[22;23;24;25;27;28;29;39m", "")).not.toContain("\u001b");
  });

  it("keeps struck-out text marked as such when there is no colour", async () => {
    const { plain } = await probe();
    expect(plain.join("\n")).toContain(`~~${MARKERS.struck}~~`);
  });

  it("hides nothing from the person: every marker in the document is drawn, with colour and without", async () => {
    const { plain, colour } = await probe();
    const strip = (lines: string[]): string => lines.join("\n").replace(/\u001b\[[0-9;]*m/g, "");
    expect(colour.join("\n")).toContain("\u001b[");
    for (const [name, marker] of Object.entries(MARKERS)) {
      expect(strip(plain), `${name} (plain)`).toContain(marker);
      expect(strip(colour), `${name} (colour)`).toContain(marker);
    }
  });
});

describe("the panel on pi's own screen", () => {
  type Window = readonly [columns: number, rows: number];

  /** What is on the screen for each document in each window. */
  async function allScreens(mode: "truecolor" | "none", windows: readonly Window[], documents: readonly string[]): Promise<string[][][]> {
    const input = JSON.stringify({ documents: documents.map(visibleDocument), windows, mode });
    const { stdout } = await run(process.execPath, [join(REPO_ROOT, "test", "support", "panel-screens.mjs"), compiledDist(), input], { maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout) as string[][][];
  }
  const screens = async (mode: "truecolor" | "none", windows: readonly Window[], document = DOCUMENT): Promise<string[][]> => (await allScreens(mode, windows, [document]))[0]!;
  /** The rows the panel takes up, without their colours and the empty columns beside it. */
  const panelRows = (screen: readonly string[]): string[] => screen.map((line) => line.replace(/\u001b\[[\d;]*m/g, "").trim()).filter((line) => line !== "");
  const FRAMED = /^[\u256d\u2502\u2570].*[\u256e\u2502\u256f]$/;

  it("is filled from edge to edge whatever it draws, and hides nothing that was written", async () => {
    // All of it at three widths, then windows where the title is cut, the body scrolls or there is no room for a frame.
    const windows: Window[] = [[130, 400], [64, 400], [44, 400], [130, 24], [64, 16], [44, 16], [36, 40]];
    const [fill, frame] = [BRAND.colors.panel, BRAND.colors.secondary].map((hex) => `2;${hexToRgb(hex).join(";")}`);
    const drawn = await screens("truecolor", windows);
    for (const [i, screen] of drawn.entries()) {
      const where = windows[i]!.join("x");
      const [columns] = windows[i]!;
      const rows = screen.map(cellsOf).filter((cells) => cells.some((cell) => cell.bg !== ""));
      expect(rows.length, where).toBeGreaterThan(5);
      for (const cells of rows) {
        const [first, last] = [cells.findIndex((cell) => cell.bg !== ""), cells.findLastIndex((cell) => cell.bg !== "")];
        const row = cells.slice(first, last + 1);
        const text = row.map((cell) => cell.char).join("");
        expect(row.every((cell) => cell.bg === fill && (cell.fg !== "" || cell.char === " ")), `${where}: ${text}`).toBe(true);
        // One clear column on each side, so nothing that was drawn is outside the fill either.
        expect([first, cells.length - 1 - last], `${where}: ${text}`).toEqual(columns > 102 ? [15, 15] : [1, 1]);
        if (columns <= 42) continue;
        expect(text, where).toMatch(FRAMED);
        expect([row[0]!, row.at(-1)!].map((cell) => [cell.fg, cell.bold]), `${where}: ${text}`).toEqual([[frame, false], [frame, false]]);
      }
    }
    for (const mode of ["truecolor", "none"] as const) {
      for (const screen of await screens(mode, [[130, 400], [64, 400]])) {
        for (const [name, marker] of Object.entries(MARKERS)) expect(panelRows(screen).join("\n"), `${name} (${mode})`).toContain(marker);
      }
    }
  });

  it("shows every word the agent can read, whatever Markdown makes of it", async () => {
    const [word, long] = ["SECRETWORD", "a ".repeat(300)];
    const hiding: Record<string, string> = {
      "a link's title, plain": `See [a](http://a.test "${word}") now`,
      "a link's title, brackets in the address": `See [a](http://a.test/(b) "${word}") now`,
      "a link's title on the next line": `See [a](http://a.test\n"${word}") now`,
      "a link's title, brackets in the text": `See [a [b] c](http://a.test "${word}") now`,
      "a link's title over 500 characters": `See [a](http://a.test "${long}${word}") now`,
      "a definition": `[a]: http://a.test "${word}"\n\ntext`,
      "an extra cell": `| a | b |\n|---|---|\n| 1 | 2 | ${word} |\n\ntext`,
      "a definition in a quote": `> [a]: http://a.test "${word}"\n\ntext`,
      "a definition over two lines": `[a\nb]: http://a.test "${word}"\n\ntext`,
      "an extra cell in a quote": `> | a | b |\n> |---|---|\n> | 1 | 2 | ${word} |\n\ntext`,
      "an extra cell in a list": `- | a | b |\n  |---|---|\n  | 1 | 2 | ${word} |\n\ntext`,
      "a title after what only looks like a fence": `\`\`\`x\`\`\`\n\nSee [a](http://a.test "${word}") now`,
      "a title after a fence left open in a list": `- item\n  \`\`\`\n  code\n\ntext\n\nSee [a](http://a.test "${word}") now`,
      "an image's long address": `See ![a](http://a.test/${"x".repeat(2100)}${word}) now`,
      "an argument in maths": `$$\n\\begin{array}{${word}} a & b \\end{array}\n$$`,
      "a comment": `text <!-- ${word} -->`,
      "a backslash and a number made of parts": `C:\\_dir and 1*0*0 ${word}`,
    };
    const shown = await allScreens("none", [[130, 400]], Object.values(hiding));
    Object.keys(hiding).forEach((name, i) => expect(panelRows(shown[i]![0]!).join("").replace(/[\u2502\s]/g, ""), name).toContain(word));
    expect(panelRows(shown.at(-1)![0]!).join("\n")).toContain("C:\\_dir and 1*0*0");
  });

  it("draws ordinary Markdown, and leaves numbers and maths as they were written", async () => {
    const drawn = panelRows((await screens("none", [[130, 400]]))[0]!).join("\n");
    expect(drawn).not.toMatch(/\]\(|\*\*|^\S*\s*#/m);
    const counted = panelRows((await screens("none", [[130, 400]], "**Steps**\n\n1. one\n1. two\n\nCosts $$x^2$$, see www.x.test."))[0]!).join("\n");
    expect(counted).toMatch(/ Steps [\s\S]* 1\. one [\s\S]* 1\. two [\s\S]* Costs \$\$x\^2\$\$, see www\.x\.test /);
    // A table so wide that its cells wrap on the panel is a table still.
    const cell = "a cell with quite a few words in it ".repeat(4).trim();
    const table = panelRows((await screens("none", [[130, 400]], `| One | Two |\n|---|---|\n| ${cell} | ${cell} |`))[0]!).join("\n");
    expect(table).toMatch(/\u250c\u2500+\u252c\u2500+\u2510/);
  });

  it("is never cut by pi, at any height from 3 to 100 rows", async () => {
    const heights = Array.from({ length: 98 }, (_, i) => 3 + i);
    const long = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
    const drawn = await screens("none", heights.map((rows) => [120, rows] as const), long);
    for (const [i, screen] of drawn.entries()) {
      const rows = panelRows(screen);
      const where = `${heights[i]} rows`;
      expect(rows.join("\n"), where).toContain("[> Accept <]");
      expect(rows.join("\n"), where).not.toContain("\u001b");
      if (heights[i]! < 13) continue;
      expect(rows[0], where).toMatch(/^\u256d\u2500 Report \u2500+\u256e$/);
      expect(rows.at(-1), where).toMatch(/^\u2570\u2500+\u256f$/);
      expect(rows.length, where).toBe(heights[i]! - 2);
    }
  });
});

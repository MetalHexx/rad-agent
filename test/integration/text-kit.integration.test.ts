import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { piBundledCli, REPO_ROOT } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";

const run = promisify(execFile);

/** The compiled `dist/`, in the dev build or inside a packaged one. */
function compiledDist(): string {
  const buildDir = process.env.RAD_AGENT_BUILD_DIR;
  return buildDir ? join(buildDir, "app", "dist") : join(REPO_ROOT, "dist");
}

/** pi's bundled entry. Loading it by this path gives the same module `loadPi()` loaded, so pi's theme can be set up as pi does at start. */
const piBundle = (): string => join(piBundledCli(), "..", "index.js");

const WIDTH = 60;

const MARKERS = {
  heading: "MarkHeading",
  list: "MarkList",
  tableHeader: "MarkTableHeader",
  tableCell: "MarkTableCell",
  tableExtraCell: "MarkTableExtra",
  quote: "MarkQuote",
  inlineCode: "MarkInline",
  codeBlock: "MarkBlock",
  codeInfo: "MarkInfo",
  linkText: "MarkLinkText",
  linkAddress: "MarkLinkAddress",
  linkTitle: "MarkLinkTitle",
  imageDescription: "MarkImageAlt",
  imageAddress: "MarkImageAddress",
  linkDefinition: "MarkDefinition",
  htmlTag: "MarkTag",
  htmlComment: "MarkComment",
  struck: "MarkStruck",
};

const DOCUMENT = [
  `# ${MARKERS.heading}`,
  "",
  `- ${MARKERS.list} first`,
  "- second",
  "",
  `| ${MARKERS.tableHeader} | b |`,
  "|---|---|",
  `| ${MARKERS.tableCell} | x | ${MARKERS.tableExtraCell} |`,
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
  `[${MARKERS.linkDefinition}]: https://example.com/definition`,
  "",
  `<${MARKERS.htmlTag}>shown</${MARKERS.htmlTag}>`,
  "",
  `<!-- ${MARKERS.htmlComment} -->`,
  "",
  "Wide: \u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8 \ud55c\uae00 \ud83d\ude80 end",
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
    await writeFile(
      file,
      `import { registerHooks } from "node:module";
const urls = [];
registerHooks({ resolve(specifier, context, next) { const result = next(specifier, context); urls.push(result.url); return result; } });
const loadedTui = () => urls.some((url) => url.includes("/@earendil-works/pi-tui/"));
const { loadPi } = await import(${JSON.stringify(pathToFileURL(join(dist, "host", "pi-runtime.js")).href)});
const { visibleDocument } = await import(${JSON.stringify(pathToFileURL(join(dist, "work", "words.js")).href)});
const pi = await loadPi();
const { initTheme } = await import(${JSON.stringify(pathToFileURL(piBundle()).href)});
initTheme();
const tuiLoadedBeforeKit = loadedTui();
const plainKit = await pi.textKit({ colour: false });
const tuiLoadedAfterKit = loadedTui();
const colourKit = await pi.textKit({ colour: true });
const text = visibleDocument(${JSON.stringify(DOCUMENT)});
const plain = [...plainKit.markdown(text, ${WIDTH})];
const colour = [...colourKit.markdown(text, ${WIDTH})];
const tooWide = [...plain, ...colour].filter((line) => plainKit.width(line) > ${WIDTH}).length;
console.log(JSON.stringify({
  tuiLoadedBeforeKit,
  tuiLoadedAfterKit,
  kitAgain: (await pi.textKit({ colour: false })) !== undefined,
  width: { wide: plainKit.width("\\u65e5\\u672c"), coloured: plainKit.width("\\u001b[31mred\\u001b[39m") },
  cut: plainKit.cut("\\u001b[31mabcdef\\u001b[39m", 3),
  plain,
  colour,
  tooWide,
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
    expect(text).not.toContain("\u001b");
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

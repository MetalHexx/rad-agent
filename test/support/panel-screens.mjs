// Opens the compiled panel over an empty screen with pi's real terminal package, as pi itself does, and prints what is
// on that screen as JSON: for each document, its screen in each window. A process of its own, because the code under test finds pi with `import.meta.resolve`.
//
//   node panel-screens.mjs <dist folder> '{"documents": ["...", ...], "windows": [[columns, rows], ...], "mode": "truecolor" | "none"}'
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, input] = process.argv.slice(2);
const { documents, windows, mode } = JSON.parse(input);
const load = (...path) => import(pathToFileURL(join(dist, ...path)).href);
const { loadPi } = await load("host", "pi-runtime.js");
const { createPainter } = await load("tui-components", "brand.js");
const { PANEL_OVERLAY_OPTIONS, createPanelComponent } = await load("tui-components", "panel", "index.js");
const { TuiMainScreen } = await import(pathToFileURL(createRequire(join(dist, "cli.js")).resolve("@earendil-works/pi-tui")).href);

const kit = await (await loadPi()).textKit();
const wide = "\u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8 ".repeat(8).trim();
const showing = (markdown) => ({
  kind: "Report",
  title: `A title that is much too long for one row of the panel, whatever its width: ${wide}`,
  fields: [
    { label: "Status", value: "Needs revision", tone: "warn" },
    { label: "Name", value: "\u65e5\u672c\u8a9e" },
    { label: "Domains", value: wide },
  ],
  message: { tone: "info", text: "Saved." },
  body: [
    { kind: "heading", text: "A HEADING" },
    { kind: "lines", lines: [{ marker: { text: "1. ", tone: "quiet" }, spans: [{ text: wide, tone: "good", bold: true }, { text: " and more" }] }] },
    { kind: "rule" },
    { kind: "markdown", text: markdown },
  ],
});
const actions = ["Accept", "Request changes", "Ask Agent", "Decline", "Open on GitHub", "Close"].map((label) => ({ id: label, label }));

function screen(content, [columns, rows]) {
  const terminal = new Proxy({ columns, rows }, { get: (size, name) => size[name] ?? (() => {}) });
  const tui = new TuiMainScreen(terminal);
  const panel = createPanelComponent(content, actions, { paint: createPainter(mode), kit, rows: () => rows, keyOf: () => "right", redraw() {}, chose() {} });
  panel.handleInput("right");
  tui.showOverlay(panel, PANEL_OVERLAY_OPTIONS);
  // pi puts its own resets, and an end of any link, around what it lays over a line.
  return tui.compositeOverlays([], columns, rows).map((line) => line.replaceAll("\u001b]8;;\u0007", ""));
}
process.stdout.write(JSON.stringify(documents.map((markdown) => windows.map((size) => screen(showing(markdown), size)))), () => process.exit(0));

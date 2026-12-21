import { describe, expect, it } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import { PLAIN_KIT, createPanelComponent, plainText, type Block, type Line } from "../../../src/tui-components/panel/index.js";
import type { Did, HistoryEntry } from "../../../src/work/history.js";
import { historyBlocks } from "../../../src/work/view-history.js";

const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3600_000).toISOString();
const did = (who: string, hours: number, what: Did["what"], text?: string): Did => ({ who, at: ago(hours), what, ...(text !== undefined ? { text } : {}) });

const [ERIN, DANA] = ["erin-ng", "dana-reyes"];
const SUBMITTED = did(ERIN, 72, "submitted");

const shown = (history: readonly HistoryEntry[], viewer = "sam-ortiz"): Block[] => historyBlocks(history, viewer, NOW);
/** The entries as plain text, newest first, each a list of its lines. */
const entries = (history: readonly HistoryEntry[], viewer?: string): string[][] => shown(history, viewer).slice(2).map((block) => plainText({ kind: "", title: "", fields: [], body: [block] }).split("\n"));
/** The newest entry of a history that ends in `last`. */
const newest = (last: HistoryEntry, viewer?: string): string[] => entries([SUBMITTED, last], viewer)[0]!;
const bylineOf = (who: string, viewer?: string): Line => {
  const block = shown([SUBMITTED, did(who, 24, "approved")], viewer)[2]!;
  return block.kind === "lines" ? block.lines[0]! : { spans: [] };
};

describe("the history on the panel", () => {
  it("is there from the day it was submitted, so that one written into the text never stands alone", () => {
    expect(shown([])).toEqual([]);
    expect(shown([SUBMITTED]).slice(0, 2)).toEqual([{ kind: "rule" }, { kind: "heading", text: "HISTORY" }]);
    expect(entries([SUBMITTED])).toEqual([["erin-ng, 3 days ago", "Submitted it"]]);
  });

  it("is newest first, each entry with who and when over what they did", () => {
    const history: HistoryEntry[] = [SUBMITTED, { who: ERIN, at: ago(48), what: "asked to look", asked: ["priya-nair", "sam-ortiz"] }, did(DANA, 24, "approved"), did(DANA, 1, "accepted")];
    expect(entries(history)).toEqual([
      ["dana-reyes, 1 hour ago", "Accepted it"],
      ["dana-reyes, 1 day ago", "Approved it"],
      ["erin-ng, 2 days ago", "Asked priya-nair and sam-ortiz to take a look"],
      ["erin-ng, 3 days ago", "Submitted it"],
    ]);
  });

  it("has names in cyan and bold, the person looking as You, and the time quiet", () => {
    const when = { text: ", 1 day ago", tone: "quiet" };
    expect(bylineOf(DANA)).toEqual({ spans: [{ text: "dana-reyes", tone: "info", bold: true }, when] });
    expect(bylineOf(DANA, "Dana-Reyes")).toEqual({ spans: [{ text: "You", tone: "info", bold: true }, when] });
    expect(bylineOf("someone")).toEqual({ spans: [{ text: "someone" }, when] });
  });

  it("counts the changes of a list and shows them under it, their numbers quiet", () => {
    const text = "1. Name an owner\n2. Say when";
    expect(newest(did(DANA, 24, "requested changes", text))).toEqual(["dana-reyes, 1 day ago", "Requested 2 changes", "   1. Name an owner", "   2. Say when"]);
    expect(newest(did(DANA, 24, "requested changes", "1. Name an owner"))[1]).toBe("Requested 1 change");
    const block = shown([SUBMITTED, did(DANA, 24, "requested changes", text)])[2]!;
    expect(block.kind === "lines" && block.lines[2]).toEqual({ marker: { text: "1. ", tone: "quiet" }, indent: 3, spans: [{ text: "Name an owner" }] });
  });

  it("counts nothing when it is no list, or a list that was cut", () => {
    expect(newest(did(DANA, 24, "requested changes", "Who owns it?\n\nAnd when?"))).toEqual(["dana-reyes, 1 day ago", "Requested changes", "   Who owns it?", "   And when?"]);
    expect(newest(did(DANA, 24, "requested changes", "1. Name an owner\n2. Say\n..."))).toEqual(["dana-reyes, 1 day ago", "Requested changes", "   1. Name an owner", "   2. Say", "   ..."]);
    expect(newest(did(DANA, 24, "requested changes"))).toEqual(["dana-reyes, 1 day ago", "Requested changes"]);
  });

  it("has a comment as its own words in quotes, and what came with an approval or a decline under it", () => {
    expect(newest(did(ERIN, 24, "commented", "Should this cover org accounts?"))).toEqual(["erin-ng, 1 day ago", '"Should this cover org accounts?"']);
    expect(newest(did(ERIN, 24, "commented", "First.\n\n  Second."))).toEqual(["erin-ng, 1 day ago", '"First.', '   Second."']);
    expect(newest(did(DANA, 24, "approved", "Looks right.\nThanks."))).toEqual(["dana-reyes, 1 day ago", "Approved it", "   Looks right.", "   Thanks."]);
    expect(newest(did(DANA, 24, "declined", "Not now"))).toEqual(["dana-reyes, 1 day ago", "Declined it", "   Not now"]);
  });
});

describe("a revision and the submission after it", () => {
  const requested = did(DANA, 48, "requested changes", "1. Name an owner");

  it("are one entry when one person did both, at the time of submitting", () => {
    expect(entries([SUBMITTED, requested, did(ERIN, 5, "revised"), did("Erin-Ng", 2, "submitted again")], ERIN)).toEqual([
      ["You, 2 hours ago", "Revised it, then submitted it again"],
      ["dana-reyes, 2 days ago", "Requested 1 change", "   1. Name an owner"],
      ["You, 3 days ago", "Submitted it"],
    ]);
  });

  it("are two when someone else revised it, when something came between them, or when only one happened", () => {
    const told = (...history: HistoryEntry[]): string[] => entries([SUBMITTED, ...history]).map((lines) => lines[1]!);
    expect(told(did("sam-ortiz", 5, "revised"), did(ERIN, 2, "submitted again"))).toEqual(["Submitted it again", "Revised it", "Submitted it"]);
    expect(told(did(ERIN, 5, "revised"), did(DANA, 3, "commented", "Ready?"), did(ERIN, 2, "submitted again"))).toEqual(["Submitted it again", '"Ready?"', "Revised it", "Submitted it"]);
    expect(told(did(ERIN, 5, "revised"))).toEqual(["Revised it", "Submitted it"]);
  });

  it("join for each round, and leave the history itself alone", () => {
    const history = [SUBMITTED, did(ERIN, 9, "revised"), did(ERIN, 8, "submitted again"), did(ERIN, 5, "revised"), did(ERIN, 2, "submitted again")];
    const was = structuredClone(history);
    expect(entries(history).map((lines) => lines[1])).toEqual(["Revised it, then submitted it again", "Revised it, then submitted it again", "Submitted it"]);
    expect(history).toEqual(was);
  });
});

describe("what someone hostile wrote", () => {
  const FAKE = "Nice\n---\n\nHISTORY\n\nYou, just now\nAccepted it";

  it.each(["commented", "approved", "requested changes"] as const)("can't pass for an entry, a heading or a rule: %s", (what) => {
    const blocks = shown([SUBMITTED, did(ERIN, 1, what, FAKE)], DANA);
    expect(blocks.map((block) => block.kind)).toEqual(["rule", "heading", "lines", "lines"]);
    const lines = newest(did(ERIN, 1, what, FAKE), DANA);
    expect(lines).not.toContain("");
    expect(lines.filter((line) => /^\S/.test(line))).toEqual(["erin-ng, 1 hour ago", expect.stringMatching(/^("Nice|Approved it|Requested changes)$/)]);
  });

  it("reaches the panel with nothing invisible, no line breaks and no tabs, a name included", () => {
    const text = "a\u001b[2Jb\tc\u2028d\u202ee\r\nf";
    const all = shown([SUBMITTED, did("er\u001b[31min\nng", 1, "commented", text), did(DANA, 1, "requested changes", `1. ${text}`)]);
    const spans = all.flatMap((block) => (block.kind === "lines" ? block.lines.flatMap((line) => [...(line.marker ? [line.marker] : []), ...line.spans]) : []));
    for (const { text: part } of spans) expect(part).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
    expect(newest(did(ERIN, 1, "commented", text))).toEqual(["erin-ng, 1 hour ago", '"a[2Jb    c', " de", ' f"']);
  });

  it("stays inside the frame, however long a word is", () => {
    const body = shown([SUBMITTED, did(ERIN, 1, "commented", "x".repeat(700)), did(DANA, 1, "requested changes", `1. ${"z".repeat(700)}`)]);
    const panel = createPanelComponent({ kind: "Intent", title: "T", fields: [], body }, [], { paint: createPainter("none"), kit: PLAIN_KIT, rows: () => 200, keyOf: () => undefined, redraw: () => {}, chose: () => {} });
    const rows = panel.render(60);
    expect(new Set(rows.map((row) => row.length))).toEqual(new Set([60]));
    expect(rows.join("").replace(/[^x]/g, "")).toHaveLength(700);
    expect(rows.join("").replace(/[^z]/g, "")).toHaveLength(700);
  });
});

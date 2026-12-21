import { describe, expect, it } from "vitest";
import { plainText, type PanelContent } from "../../../src/tui-components/panel/index.js";

const CONTENT: PanelContent = {
  kind: "Report",
  title: "Let people export their reports",
  fields: [
    { label: "Status", value: "Waiting for you", tone: "info" },
    { label: "Comments", value: "None" },
  ],
  body: [
    { kind: "heading", text: "WHAT CHANGED" },
    { kind: "lines", lines: [{ marker: { text: "1. " }, spans: [{ text: "One, ", bold: true }, { text: "and more" }] }, { indent: 3, spans: [{ text: "two" }] }] },
    { kind: "markdown", text: "\n# Problem\n\nIt is **slow**.\n\n" },
    { kind: "rule" },
    { kind: "lines", lines: [{ spans: [{ text: "The end" }] }] },
  ],
};
const HEAD = "Let people export their reports\nStatus: Waiting for you\nComments: None";

describe("the panel's content as plain text", () => {
  it("is the title, the fields and every block, with Markdown as it was written but moved in, and a rule as dashes", () => {
    expect(plainText(CONTENT)).toBe(`${HEAD}\n\nWHAT CHANGED\n\n1. One, and more\n   two\n\n  # Problem\n\n  It is **slow**.\n\n--------------------\n\nThe end`);
  });

  it("has the message under the title, with its mark", () => {
    expect(plainText({ ...CONTENT, message: { tone: "warn", text: "Not accepted." } }).split("\n").slice(0, 3)).toEqual([CONTENT.title, "! Not accepted.", "Status: Waiting for you"]);
    expect(plainText({ ...CONTENT, message: { tone: "info", text: "Saved." } })).toContain("\n> Saved.\n");
  });

  it("has no line of someone's Markdown that passes for one of its own", () => {
    const fake = "Text.\n\n--------------------\n\nHISTORY\n\nYou, just now\n\tApproved it";
    const own = plainText({ ...CONTENT, body: [{ kind: "markdown", text: fake }, { kind: "rule" }, { kind: "heading", text: "HISTORY" }] }).slice(HEAD.length);
    expect(own.split("\n").filter((line) => /^\S/.test(line))).toEqual(["--------------------", "HISTORY"]);
  });

  it("cuts only the body, and says how much of it is left", () => {
    const long: PanelContent = { ...CONTENT, message: { tone: "info", text: "Saved." }, body: [{ kind: "markdown", text: "\ud83d\ude80".repeat(5000) }] };
    const [head, body] = plainText(long, { maxBody: 4000 }).split("\n\n");
    expect(head).toBe(HEAD.replace("\n", "\n> Saved.\n"));
    expect(body).toBe(`  ${"\ud83d\ude80".repeat(3998)}...\n(1002 more characters are not shown here.)`);
    expect(plainText(long, { maxBody: 5002 })).not.toContain("...");
  });

  it("is only the head when there is nothing in the body", () => {
    expect(plainText({ ...CONTENT, body: [{ kind: "markdown", text: " \n" }] })).toBe(HEAD);
  });
});

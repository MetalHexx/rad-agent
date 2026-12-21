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
  it("is the title, the fields and every block, with Markdown as it was written and a rule as dashes", () => {
    expect(plainText(CONTENT)).toBe(`${HEAD}\n\nWHAT CHANGED\n\n1. One, and more\n   two\n\n# Problem\n\nIt is **slow**.\n\n--------------------\n\nThe end`);
  });

  it("has the message under the title, with its mark", () => {
    expect(plainText({ ...CONTENT, message: { tone: "warn", text: "Not accepted." } }).split("\n").slice(0, 3)).toEqual([CONTENT.title, "! Not accepted.", "Status: Waiting for you"]);
    expect(plainText({ ...CONTENT, message: { tone: "info", text: "Saved." } })).toContain("\n> Saved.\n");
  });

  it("cuts only the body, and says so", () => {
    const long: PanelContent = { ...CONTENT, message: { tone: "info", text: "Saved." }, body: [{ kind: "markdown", text: "\ud83d\ude80".repeat(5000) }] };
    const [head, body] = plainText(long, { maxBody: 4000 }).split("\n\n");
    expect(head).toBe(HEAD.replace("\n", "\n> Saved.\n"));
    expect(body).toBe(`${"\ud83d\ude80".repeat(4000)}\n...`);
    expect(plainText(long, { maxBody: 5000 })).not.toContain("...");
  });

  it("is only the head when there is nothing in the body", () => {
    expect(plainText({ ...CONTENT, body: [{ kind: "markdown", text: " \n" }] })).toBe(HEAD);
  });
});

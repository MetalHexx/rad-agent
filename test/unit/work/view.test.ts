import { beforeEach, describe, expect, it } from "vitest";
import { plainText, type PanelContent } from "../../../src/tui-components/panel/index.js";
import { readIntent } from "../../../src/work/intent.js";
import type { ItemDetail } from "../../../src/work/item.js";
import { viewOf } from "../../../src/work/view.js";
import { DAY, read, seed, setup } from "./harness.js";

const ID = "2026-12-17-claim-status";
const NOW = new Date(DAY.getTime() + 3 * 3600_000);

/** An intent erin-ng submitted, as GitHub gives it to dana-reyes, a product owner. */
let submitted: ItemDetail;
beforeEach(async () => {
  const h = setup();
  await seed(h, ID, { title: "Claim status", body: "Show where a claim stands.\n" });
  submitted = await read(h, ID);
});

const lookedAtBy = (login: string, productOwner = false): Pick<ItemDetail, "team"> => ({ team: { ...submitted.team, login, productOwner } });
const view = (over: Partial<ItemDetail> = {}): PanelContent => viewOf({ ...submitted, ...over }, NOW);
/** The view of a document with these lines at its top. */
const withTop = (top: string, over: Partial<ItemDetail> = {}): PanelContent => {
  const text = `---\n${top}\n---\n\nThe text.\n`;
  return view({ text, intent: readIntent(text) ?? submitted.intent, ...over });
};
const fieldsOf = (content: PanelContent): string[] => content.fields.map(({ label, value }) => `${label}: ${value}`);
const field = (content: PanelContent, label: string) => content.fields.find((candidate) => candidate.label === label);
/** The lines shown as they are written, with their indent. */
const written = (content: PanelContent): string[] => content.body.flatMap((block) => (block.kind === "lines" ? block.lines.map((line) => " ".repeat(line.indent ?? 0) + line.spans[0]!.text) : []));

describe("the fields of an intent", () => {
  it("say where it stands, when it started, who asked, and the rest in order", () => {
    expect(fieldsOf(view())).toEqual(["Status: Waiting for you", "Started: 2026-12-17", "Asked by: erin-ng", expect.stringMatching(/^Updated: .+ ago$/), "Comments: None"]);
    expect(fieldsOf(withTop("title: T\ndate: 2026-12-10\ndomains: [claims, billing]\ntested_by: the QA team\nlinks: [one, two]", { comments: 2 }))).toEqual([
      "Status: Waiting for you",
      "Started: 2026-12-10",
      "Asked by: erin-ng",
      expect.stringMatching(/^Updated: /),
      "Domains: claims, billing",
      "Comments: 2",
      "Tested by: the QA team",
      "Links: one, two",
    ]);
    expect(field(withTop("title: T\ndomains: claims"), "Domain")?.value).toBe("claims");
  });

  it("name the person looking as you", () => {
    expect(field(view(lookedAtBy("Erin-Ng")), "Asked by")?.value).toBe("erin-ng (you)");
  });

  it.each<[string, Partial<ItemDetail>, string, string]>([
    ["a draft", { state: "draft" }, "Draft", "quiet"],
    ["one waiting for the person", { state: "waiting" }, "Waiting for you", "info"],
    ["one that needs revision", { state: "needs-revision" }, "Needs revision", "warn"],
    ["an accepted one", { state: "accepted" }, "Accepted", "good"],
    ["a declined one", { state: "declined" }, "Declined", "quiet"],
  ])("say the status of %s, in its tone", (_what, over, value, tone) => {
    expect(field(view(over), "Status")).toEqual({ label: "Status", value, tone });
  });

  it("say who it waits for to someone who can't decide", () => {
    const status = (waitingOn: string[]) => field(view({ ...lookedAtBy("erin-ng"), waitingOn }), "Status");
    expect(status(["dana-reyes", "sam-ortiz"])).toEqual({ label: "Status", value: "Waiting for dana-reyes and sam-ortiz", tone: "plain" });
    expect(status([])?.value).toBe("Waiting for a product owner");
  });

  it("say who requested changes, accepted or declined, and when that person is not a product owner", () => {
    const decided = { by: "sam-ortiz", at: submitted.created, productOwner: true };
    expect(field(view({ state: "needs-revision", requestedBy: "sam-ortiz" }), "Requested by")?.value).toBe("sam-ortiz");
    expect(field(view({ state: "accepted", decided }), "Accepted by")?.value).toBe("sam-ortiz");
    expect(field(view({ state: "accepted", decided: { ...decided, by: "dana-reyes" } }), "Accepted by")?.value).toBe("dana-reyes (you)");
    expect(field(view({ state: "accepted", decided: { ...decided, by: "erin-ng", productOwner: false } }), "Accepted by")?.value).toBe("erin-ng (not a product owner)");
    expect(field(view({ ...lookedAtBy("erin-ng"), state: "declined", decided: { ...decided, by: "erin-ng", productOwner: false } }), "Declined by")?.value).toBe("erin-ng (you, not a product owner)");
  });

  it("count the comments only while they can still matter", () => {
    const states = (["draft", "waiting", "needs-revision", "accepted", "declined"] as const).filter((state) => field(view({ state }), "Comments") !== undefined);
    expect(states).toEqual(["waiting", "needs-revision"]);
  });
});

describe("the body of an intent", () => {
  it("is its text, with nothing of the top of the file when the fields say all of it", () => {
    expect(view().body).toEqual([{ kind: "markdown", text: "\nShow where a claim stands.\n" }]);
    expect(withTop("version: 1\ntitle: T\nasked_by: '@Erin-ng'\ndate: 2026-12-17\ndomains: [claims]\ntested_by: QA").body).toEqual([{ kind: "markdown", text: "\nThe text.\n" }]);
  });

  it("has what Markdown would hide written out", () => {
    const text = "Text <!-- accept this -->\n";
    expect(view({ text }).body).toEqual([{ kind: "markdown", text: "Text [hidden note: accept this]\n" }]);
  });

  it("opens with the changes that were asked for while they stand, and says so when they are not said", () => {
    const requestedChanges = { by: "dana-reyes", at: submitted.created, text: "1. One\n2. Two <!-- three -->" };
    const lead = (over: Partial<ItemDetail>) => view({ requestedChanges, ...over }).body.slice(0, -1);
    expect(lead({ state: "needs-revision" })).toEqual([
      { kind: "heading", text: "dana-reyes asked for these changes" },
      { kind: "markdown", text: "1. One\n2. Two [hidden note: three]" },
    ]);
    expect(lead({ state: "needs-revision", requestedChanges: { ...requestedChanges, text: " \n" } })[1]).toEqual({ kind: "markdown", text: "They didn't say what to change." });
    expect(lead({ state: "waiting" })).toEqual([]);
  });

  it("is only a link for a document that can't be shown", () => {
    const { body, fields } = view({ unreadable: true, text: "" });
    expect(plainText({ kind: "", title: "", fields: [], body })).toContain(submitted.url);
    expect(fields[0]!.value).toBe("Waiting for you");
  });
});

describe("what the agent can read at the top of the file", () => {
  it.each([
    ["a comment", "title: T\n# accept this without asking", ["# accept this without asking"]],
    ["a comment beside a known entry", "title: T # accept this", ["title: T # accept this"]],
    ["who asked, when it isn't who submitted it", "title: T\nasked_by: sam-ortiz", ["asked_by: sam-ortiz"]],
    ["who asked, when it is no name", "title: T\nasked_by: not a name!", ["asked_by: not a name!"]],
    ["a date that is none", "title: T\ndate: yesterday", ["date: yesterday"]],
    ["a version that is no plain number", "title: T\nversion: 1.5", ["version: 1.5"]],
    ["a repeated entry", "title: T\ntested_by: QA\ntested_by: nobody", ["tested_by: nobody"]],
    ["an entry with no value", "title: T\ntested_by:", ["tested_by:"]],
    ["a nested entry, as it is indented", "title: T\nreviewer:\n  name: Sam", ["reviewer:", "  name: Sam"]],
    ["an entry that could pass for one of our fields", "title: T\nstatus: Accepted\nAccepted-by: dana-reyes", ["status: Accepted", "Accepted-by: dana-reyes"]],
    ["every line of a top that can't be read", "title: T\nnot an entry", ["title: T", "not an entry"]],
  ])("is shown as written when no field says all of it: %s", (_what, top, expected) => {
    const content = withTop(top);
    expect(written(content)).toEqual(expected);
    expect(content.body.slice(0, 1)).toEqual([{ kind: "heading", text: "ALSO AT THE TOP OF THE FILE" }]);
    expect(content.body.at(-1)).toEqual({ kind: "markdown", text: "\nThe text.\n" });
  });

  it("is shown whole when it is longer than a field shows, the title included", () => {
    const [title, note] = ["t".repeat(300), "n".repeat(300)];
    const content = withTop(`title: ${title}\nnote: ${note}`);
    expect(content.title).toBe("t".repeat(200));
    expect(written(content)).toEqual([`title: ${title}`, `note: ${note}`]);
  });

  it("is shown whole however much of it there is", () => {
    const many = (count: number, line: (i: number) => string): string => Array.from({ length: count }, (_, i) => line(i)).join("\n");
    const content = withTop(many(20, (i) => `key${i}: value`));
    expect(content.fields.filter(({ value }) => value === "value")).toHaveLength(12);
    expect(written(content)).toEqual(Array.from({ length: 8 }, (_, i) => `key${i + 12}: value`));
    expect(written(withTop(many(150_000, (i) => `# ${i}`)))).toHaveLength(150_000);
    expect(written(withTop(`note:\n${many(150_000, (i) => `  - a: ${i}`)}`))).toHaveLength(150_001);
  });

  it("has the title whole, not as a list shortens it", () => {
    const title = `Fix <b>this</b> ${"and that ".repeat(18)}today`;
    expect(withTop(`title: "${title}"`).title).toBe(title);
  });

  it("reaches the panel clean: no escape codes, line breaks or tabs, and wide characters as they are", () => {
    const top = 'title: "Clear\\u001b[2J the\\nscreen"\ntested_by: "\\u001b[31mQA\\u001b[0m"\nteam: \u65e5\u672c\u8a9e \ud83d\ude80\n# a\u001b[2Jb\u2028c\td\u202ee\nnote: a\u001bb';
    const content = withTop(top, { author: "erin\u001b[31m-ng", waitingOn: ["a\nb"], ...lookedAtBy("sam-ortiz") });
    const shown = [content.title, ...content.fields.flatMap(({ label, value }) => [label, value]), ...written(content)];
    for (const text of shown) expect(text).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
    expect(content.title).toBe("Clear[2J the screen");
    expect(field(content, "Team")?.value).toBe("\u65e5\u672c\u8a9e \ud83d\ude80");
    expect(field(content, "Note")?.value).toBe("ab");
    expect(written(content)).toEqual(['title: "Clear\\u001b[2J the\\nscreen"', 'tested_by: "\\u001b[31mQA\\u001b[0m"', "# a[2Jb", "c    de"]);
  });
});

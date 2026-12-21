import { describe, expect, it } from "vitest";
import { visibleDocument } from "../../../src/work/text.js";
import { boardNotice, factsLine, listLabel, panelDocument, stateWords } from "../../../src/work/words.js";

describe("the panel", () => {
  const item = { text: "---\ntitle: T\n---\n\nBody <!-- x -->\n", state: "waiting" as const, url: "https://github.com/Acme/team/pull/1" };

  it("is the intent, made visible", () => {
    expect(panelDocument(item)).toBe(visibleDocument(item.text));
  });

  it("opens with who sent it back and all their points when it was sent back", () => {
    const shown = panelDocument({ ...item, state: "sent-back", sentBack: { by: "dana-reyes", points: "1. One\n2. Two <!-- hidden -->" } });
    expect(shown.startsWith("Sent back by dana-reyes.")).toBe(true);
    expect(shown.indexOf("1. One")).toBeLessThan(shown.indexOf("title: T"));
    expect(shown).toContain("2. Two [hidden note: hidden]");
    expect(shown).toContain("Body [hidden note: x]");
  });

  it("links to GitHub for a document it cannot show", () => {
    expect(panelDocument({ ...item, unreadable: true })).toContain(item.url);
  });
});

describe("lists, facts and notices", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const waiting = { title: "Claim <b>status</b>", author: "erin-ng", state: "waiting" as const, created: "2026-12-14T12:00:00Z", updated: "2026-12-17T09:00:00Z", comments: 2 };

  it("labels a row and a facts line", () => {
    expect(listLabel(waiting, now)).toBe("Claim (b)status(/b) (waiting, erin-ng, 3 hours ago)");
    expect(factsLine(waiting, now)).toBe("Waiting for a product owner to decide. Asked by erin-ng, 3 days ago. 2 comments.");
    expect(factsLine({ ...waiting, comments: 0 }, now)).toContain("No comments.");
  });

  it("names someone who decided on GitHub without being a product owner, and never calls it an owner's decision", () => {
    expect(stateWords("accepted", { by: "erin-ng", productOwner: false })).toMatch(/erin-ng.*not a product owner/);
    expect(stateWords("accepted", { by: "dana-reyes", productOwner: true })).toBe("accepted");
  });

  it("says nothing when there is nothing to say", () => {
    expect(boardNotice({ waitingForMe: [] })).toBeUndefined();
    expect(boardNotice({ waitingForMe: [{ state: "waiting" }, { state: "waiting" }, { state: "sent-back" }] })).toMatch(/2 intents are waiting.*1 of your intents was sent back/);
  });
});

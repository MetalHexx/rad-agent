import { describe, expect, it } from "vitest";
import { PRODUCT } from "../../../src/product.js";
import { visibleDocument } from "../../../src/work/text.js";
import {
  boardNotice,
  didWords,
  factsLine,
  handedOverWords,
  itemForAgent,
  listLabel,
  noLonger,
  panelDocument,
  pullDescription,
  stateWords,
  submitAgainRefused,
  submittedButNotAsked,
  submittedTo,
  submittedToNobody,
} from "../../../src/work/words.js";

const URL = "https://github.com/Acme/team/pull/1";

describe("the panel", () => {
  const item = { text: "---\ntitle: T\n---\n\nBody <!-- x -->\n", state: "waiting" as const, url: URL };

  it("is the intent, made visible", () => {
    expect(panelDocument(item)).toBe(visibleDocument(item.text));
  });

  it("opens with who requested changes and all of them when it needs revision", () => {
    const shown = panelDocument({ ...item, state: "needs-revision", requestedChanges: { by: "dana-reyes", text: "1. One\n2. Two <!-- hidden -->" } });
    expect(shown.startsWith("dana-reyes asked for these changes:\n\n1. One")).toBe(true);
    expect(shown.indexOf("1. One")).toBeLessThan(shown.indexOf("title: T"));
    expect(shown).toContain("2. Two [hidden note: hidden]");
    expect(shown).toContain("Body [hidden note: x]");
  });

  it("says so when the request for changes has no text", () => {
    const requestedChanges = { by: "dana-reyes", text: " \n" };
    expect(panelDocument({ ...item, state: "needs-revision", requestedChanges })).toContain("dana-reyes asked for these changes:\n\nThey didn't say what to change.\n");
    const forAgent = itemForAgent({ ...item, id: "2026-12-17-t", title: "T", author: "erin-ng", state: "needs-revision", intent: { domains: [] }, requestedChanges, history: [] });
    expect(forAgent).toContain("The changes dana-reyes asked for.");
    expect(forAgent).toContain("They didn't say what to change.");
  });

  it("tells the agent what was asked for once it was submitted again, and that it was before", () => {
    const requestedChanges = { by: "dana-reyes", text: "1. Name an owner" };
    const forAgent = itemForAgent({ ...item, id: "2026-12-17-t", title: "T", author: "erin-ng", intent: { domains: [] }, requestedChanges, history: [] });
    expect(forAgent).toContain("The changes dana-reyes asked for, before it was submitted again.");
    expect(forAgent).toContain("1. Name an owner");
    expect(panelDocument({ ...item, requestedChanges })).toBe(visibleDocument(item.text));
  });

  it("links to GitHub for a document it cannot show", () => {
    expect(panelDocument({ ...item, unreadable: true })).toContain(item.url);
  });
});

describe("lists, facts and notices", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const waiting = { title: "Claim <b>status</b>", author: "erin-ng", state: "waiting" as const, created: "2026-12-14T12:00:00Z", updated: "2026-12-17T09:00:00Z", comments: 2, waitingOn: ["dana-reyes"] };
  const [dana, erin, sam] = [{ login: "dana-reyes", productOwner: true }, { login: "Erin-Ng", productOwner: false }, { login: "sam-ortiz", productOwner: false }];

  it("labels a row for the person looking: what waits for them, who asked, and who requested changes", () => {
    const label = (item: Parameters<typeof listLabel>[0], viewer: typeof dana) => listLabel({ ...item, title: "T" }, viewer, now);
    const back = { ...waiting, state: "needs-revision" as const, waitingOn: [], requestedBy: "dana-reyes" };
    const draft = { ...waiting, state: "draft" as const, waitingOn: [] };
    expect(label(waiting, dana)).toBe("T (waiting for you, asked by erin-ng, 3 hours ago)");
    expect(label(waiting, sam)).toBe("T (waiting for dana-reyes, asked by erin-ng, 3 hours ago)");
    expect(label(waiting, erin)).toBe("T (waiting for dana-reyes, 3 hours ago)");
    expect(label({ ...waiting, author: "dana-reyes" }, dana)).toBe("T (waiting for you, 3 hours ago)");
    expect(label(back, erin)).toBe("T (needs revision, requested by dana-reyes, 3 hours ago)");
    expect(label(back, dana)).toBe("T (needs revision, asked by erin-ng, 3 hours ago)");
    expect(label(draft, erin)).toBe("T (draft, 3 hours ago)");
  });

  it.each([
    [[], "a product owner"],
    [["a"], "a"],
    [["a", "b"], "a and b"],
    [["a", "b", "c"], "a, b and c"],
    [["a", "b", "c", "d"], "a, b and 2 others"],
    [["a", "b", "c", "d", "e"], "a, b and 3 others"],
  ])("names at most two of %j, and three rather than one other", (waitingOn, expected) => {
    expect(listLabel({ ...waiting, waitingOn }, sam, now)).toContain(`(waiting for ${expected}, asked by`);
  });

  it("cleans what a row and a facts line show", () => {
    expect(listLabel({ ...waiting, author: "<b>x</b>", waitingOn: ["a\u200bb"] }, sam, now)).toBe("Claim (b)status(/b) (waiting for ab, asked by (b)x(/b), 3 hours ago)");
    expect(factsLine(waiting, now)).toBe("Waiting for a product owner to decide. Asked by erin-ng, 3 days ago. 2 comments.");
    expect(factsLine({ ...waiting, comments: 0 }, now)).toContain("No comments.");
  });

  it("names someone who decided on GitHub without being a product owner, and never calls it an owner's decision", () => {
    expect(stateWords("accepted", { by: "erin-ng", productOwner: false })).toMatch(/erin-ng.*not a product owner/);
    expect(stateWords("accepted", { by: "dana-reyes", productOwner: true })).toBe("accepted");
  });

  it("says where a draft and an intent that needs revision stand", () => {
    expect(stateWords("draft")).toBe("a draft, not submitted yet");
    expect(stateWords("needs-revision")).toBe("needs revision");
  });

  it("says nothing when there is nothing to say", () => {
    expect(boardNotice({ waitingForMe: [] })).toBeUndefined();
  });

  it("says at startup what waits for a decision and what needs revision", () => {
    const [waits, revise] = [{ state: "waiting" as const }, { state: "needs-revision" as const }];
    expect(boardNotice({ waitingForMe: [revise] })).toBe("1 of your intents needs revision. Open /work to see it.");
    expect(boardNotice({ waitingForMe: [revise, revise] })).toBe("2 of your intents need revision. Open /work to see them.");
    expect(boardNotice({ waitingForMe: [waits, waits, revise] })).toBe("2 intents are waiting for you to decide. 1 of your intents needs revision. Open /work to see them.");
  });
});

describe("the history", () => {
  const [who, at] = ["erin-ng", "2026-12-17T09:00:00Z"];

  it("says each thing to read on from a name", () => {
    expect(didWords({ who, at, what: "submitted" })).toBe("submitted it");
    expect(didWords({ who, at, what: "submitted again" })).toBe("submitted it again");
    expect(didWords({ who, at, what: "asked to look", asked: ["priya-nair", "sam-ortiz"] })).toBe("asked priya-nair and sam-ortiz to take a look");
  });

  it("is lines the agent can read as sentences, oldest first, with what was written", () => {
    const forAgent = itemForAgent({
      id: "2026-12-17-t",
      title: "T",
      author: who,
      state: "waiting",
      intent: { domains: [] },
      text: "Body",
      url: URL,
      history: [
        { who, at, what: "submitted" },
        { who: "dana-reyes", at, what: "asked to look", asked: ["sam-ortiz"] },
        { who: "sam-ortiz", at, what: "requested changes", text: "1. One\n2. Two" },
      ],
    });
    expect(forAgent).toContain(
      [`erin-ng (${at}) submitted it`, `dana-reyes (${at}) asked sam-ortiz to take a look`, `sam-ortiz (${at}) requested changes: 1. One / 2. Two`].join("\n"),
    );
  });
});

describe("submitting", () => {
  it("names everyone who was asked, and says what happens next", () => {
    const rest = `They'll see it the next time they open ${PRODUCT.name}, and you'll see their answer in /work. Follow it on GitHub: ${URL}`;
    expect(submittedTo(["dana-reyes"], URL)).toBe(`Submitted to dana-reyes. ${rest}`);
    expect(submittedTo(["dana-reyes", "sam-ortiz"], URL)).toBe(`Submitted to dana-reyes and sam-ortiz. ${rest}`);
    expect(submittedTo(["dana-reyes", "sam-ortiz", "erin-ng"], URL)).toBe(`Submitted to dana-reyes, sam-ortiz and erin-ng. ${rest}`);
  });

  it("says so when nobody was asked, and why", () => {
    expect(submittedToNobody(URL)).toBe(`Submitted, but there is no other product owner, so nobody has been asked to look at it. Follow it on GitHub: ${URL}`);
    expect(submittedButNotAsked(URL)).toBe(`Submitted, but GitHub wouldn't ask the product owners to look at it. Send them this link yourself: ${URL}`);
    expect(submitAgainRefused(URL)).toBe(`GitHub wouldn't ask anyone to look at it again, so nothing was submitted. ${URL}`);
  });

  it("says on GitHub how to decide there, in GitHub's own words", () => {
    const description = pullDescription({ asker: "erin-ng", url: URL });
    expect(description).toContain("approve and merge to accept it, request changes to ask for a revision, or close it to decline it.");
    expect(description).toContain(`Submitted through ${PRODUCT.name}.`);
  });
});

describe("what the person is told about an action", () => {
  it("says which one is no longer possible", () => {
    expect(noLonger("submit")).toBe("You can't submit this intent any more. Look at it again.");
    expect(noLonger("request-changes")).toBe("You can't request changes on this intent any more. Look at it again.");
    expect(noLonger("ask")).toBe("You can't ask about this intent any more. Look at it again.");
  });

  it("says what happens next once the agent has it, naming only a button the person has", () => {
    const author = "erin-ng";
    expect(handedOverWords("request-changes", { author })).toBe("Tell the agent what needs to change. It will write the changes up and show you before anything is sent to erin-ng.");
    expect(handedOverWords("revise", { author, next: "submit" })).toBe("The agent will revise this with you. Nothing is submitted until you choose Submit.");
    expect(handedOverWords("revise", { author, next: "accept" })).toBe("The agent will revise this with you. Nothing is accepted until you choose Accept.");
    expect(handedOverWords("revise", { author })).toBe("The agent will revise this with you.");
  });
});

import { describe, expect, it } from "vitest";
import { PRODUCT } from "../../../src/product.js";
import {
  askComment,
  boardNotice,
  changesRequested,
  didWords,
  handedOverWords,
  listLabel,
  lookMessage,
  lookTitle,
  noLonger,
  pullDescription,
  savedMessage,
  stateWords,
  submitAgainRefused,
  submittedButNotAsked,
  submittedTo,
  submittedToNobody,
} from "../../../src/work/words.js";
import { read, seed, setup } from "./harness.js";

const URL = "https://github.com/Acme/team/pull/1";

describe("lists and notices", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const waiting = { title: "Claim <b>status</b>", author: "erin-ng", state: "waiting" as const, updated: "2026-12-17T09:00:00Z", waitingOn: ["dana-reyes"] };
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

  it("cleans what a row shows", () => {
    expect(listLabel({ ...waiting, author: "<b>x</b>", waitingOn: ["a\u200bb"] }, sam, now)).toBe("Claim (b)status(/b) (waiting for ab, asked by (b)x(/b), 3 hours ago)");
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
});

describe("submitting", () => {
  const rest = `They'll see it the next time they open ${PRODUCT.name}. If they request changes, you'll see it in /work. Follow it on GitHub: ${URL}`;

  it("names everyone who was asked, and says what happens next", () => {
    expect(submittedTo(["dana-reyes"], "erin-ng", URL)).toBe(`Submitted to dana-reyes. ${rest}`);
    expect(submittedTo(["dana-reyes", "sam-ortiz"], "erin-ng", URL)).toBe(`Submitted to dana-reyes and sam-ortiz. ${rest}`);
    expect(submittedTo(["dana-reyes", "sam-ortiz", "priya-nair"], "erin-ng", URL)).toBe(`Submitted to dana-reyes, sam-ortiz and priya-nair. ${rest}`);
  });

  it("doesn't tell a product owner to wait for themself", () => {
    expect(submittedTo(["Dana-Reyes", "sam-ortiz"], "dana-reyes", URL)).toBe(`Submitted to sam-ortiz. ${rest}`);
    expect(submittedTo(["Dana-Reyes"], "dana-reyes", URL)).toBe(`Submitted. It waits for you to decide, in /work. Follow it on GitHub: ${URL}`);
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
  });

  it("says what happens next once the agent has it, naming only a button the person has", () => {
    const author = "erin-ng";
    expect(handedOverWords("ask", { author })).toBe("Asking the agent about this intent. Nothing is posted to GitHub.");
    expect(handedOverWords("request-changes", { author })).toBe("Tell the agent what needs to change. It will write the changes up and show you before anything is sent to erin-ng.");
    expect(handedOverWords("revise", { author, next: "submit" })).toBe("The agent will revise this with you. Nothing is submitted until you choose Submit.");
    expect(handedOverWords("revise", { author, next: "accept" })).toBe("The agent will revise this with you. Nothing is accepted until you choose Accept.");
    expect(handedOverWords("revise", { author })).toBe("The agent will revise this with you.");
  });
});

describe("what the person is told once changes were requested", () => {
  it("says they were sent, to whom, where they will be seen and where to follow it, as the notice of a submit does", () => {
    expect(changesRequested("erin-ng", URL)).toBe(`Changes requested. erin-ng will see them the next time they open ${PRODUCT.name}, in /work. Follow it on GitHub: ${URL}`);
  });

  it("cleans the name, and says nothing is still to come", () => {
    const told = changesRequested("<b>erin-ng\n", URL);
    expect(told).toMatch(/^Changes requested\. \(b\)erin-ng will see them/);
    expect(told).not.toMatch(/[<\n]/);
    expect(told).not.toMatch(/Nothing|until|before|confirm/i);
  });
});

describe("asking someone to look", () => {
  it("shows the comment whole, the @mention included, and says whose name is on it", () => {
    const comment = askComment("sam-ortiz", " Could you check the limits?\nI'm unsure about the cost.\u200b ");
    expect(comment).toBe("@sam-ortiz Could you check the limits?\nI'm unsure about the cost.");
    expect(lookTitle({ name: "Sam Ortiz", github: "sam-ortiz" })).toBe("Ask Sam Ortiz (@sam-ortiz) to take a look?");
    expect(lookTitle({ name: "", github: "sam-ortiz" })).toBe("Ask sam-ortiz to take a look?");
    expect(lookMessage("Claim status", comment)).toBe(`This asks them for a review of "Claim status" on GitHub and posts this comment under your name:\n${comment}`);
  });

  it("speaks of no comment when there is no note", () => {
    for (const note of [undefined, " \n"]) expect(askComment("sam-ortiz", note)).toBeUndefined();
    expect(lookMessage("Claim status", undefined)).toBe('This asks them for a review of "Claim status" on GitHub.');
  });
});

describe("what the panel says after a save", () => {
  it("names nobody it can't, and only a button the person or the author has", async () => {
    const h = setup();
    const id = "2026-12-17-claim-status";
    await seed(h, id, { submitted: false });
    const draft = await read(h, id);
    expect(savedMessage(draft, undefined)).toBe("Saved. erin-ng can submit it when it's ready.");
    expect(savedMessage({ ...draft, author: "sam-ortiz" }, undefined)).toBe("Saved. sam-ortiz can accept it when it's ready.");
    expect(savedMessage({ ...draft, author: "someone" }, undefined)).toBe("Saved.");

    const waiting = { ...draft, state: "waiting" as const, team: { ...draft.team, login: "erin-ng", productOwner: false } };
    expect(savedMessage({ ...waiting, waitingOn: ["a", "b", "c", "d"] }, undefined)).toBe("Saved. a, b and 2 others will see the new version.");
    expect(savedMessage({ ...waiting, waitingOn: [] }, undefined)).toBe("Saved.");
    // Saved as it was: there is nothing new to submit.
    expect(savedMessage({ ...draft, state: "needs-revision", standing: ["dana-reyes"] }, undefined)).toBe("Saved.");
    // Revised by the owner who asked for the changes: nobody is left to look again.
    expect(savedMessage({ ...draft, state: "needs-revision", standing: ["dana-reyes"] }, "accept")).toBe("Saved. Choose Accept when it's ready.");
  });

  it("names every owner who has not been asked to look again, and never the person who is saving", async () => {
    const h = setup();
    const id = "2026-12-17-claim-status";
    await seed(h, id, { submitted: false });
    const draft = await read(h, id);
    const saving = (login: string, standing: string[]) => savedMessage({ ...draft, state: "needs-revision", standing, team: { ...draft.team, login, productOwner: login !== "erin-ng" } }, "submit");
    expect(saving("erin-ng", ["dana-reyes"])).toBe("Saved. dana-reyes hasn't been asked to look again. Choose Submit to send it.");
    expect(saving("dana-reyes", ["dana-reyes"])).toBe("Saved. Choose Submit to send it for review again.");
    expect(saving("erin-ng", ["sam-ortiz", "dana-reyes"])).toBe("Saved. sam-ortiz and dana-reyes haven't been asked to look again. Choose Submit to send it.");
    expect(saving("dana-reyes", ["dana-reyes", "sam-ortiz"])).toBe("Saved. sam-ortiz hasn't been asked to look again. Choose Submit to send it.");
    expect(saving("erin-ng", ["a", "b", "c", "d"])).toBe("Saved. a, b and 2 others haven't been asked to look again. Choose Submit to send it.");
  });
});

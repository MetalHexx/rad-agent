import { describe, expect, it } from "vitest";
import { composeInstructions } from "../../../src/team/instructions.js";
import { DEFAULTS, TOPICS, handOverText, isTopic, talkingTo } from "../../../src/work/instructions.js";
import type { ItemDetail } from "../../../src/work/item.js";

/** The question every go-ahead is asked with: yes means the action named, and the person is always invited to keep talking. */
const goAhead = (shall: string, verb: string): string => `"Shall I ${shall}? Say yes to ${verb}, or tell me what else you'd like to change or talk through."`;

describe("the default instructions", () => {
  it("has a short text for each topic", () => {
    expect([...TOPICS]).toEqual(["interview", "intent", "briefing", "request-changes"]);
    for (const topic of TOPICS) expect(DEFAULTS[topic].length, topic).toBeLessThanOrEqual(1200);
  });

  it("asks for a go-ahead the same way each time: yes means the action, and the person may keep talking", () => {
    expect(DEFAULTS.interview).toContain(`show the whole text and ask: ${goAhead("save it", "save")} An answer to one of your questions is not a yes to save. Only when they say yes to that, save it with work_item (action save). If they want to talk it over, keep talking.`);
    expect(DEFAULTS["request-changes"]).toContain(`Show the list and ask: ${goAhead("send this", "send")} Only when they say yes, send it with work_item (action request_changes).`);
    expect(DEFAULTS.interview).not.toContain("does this read right");
  });

  it("never asks whether a text reads right or says what the person means, which a yes to would act on", () => {
    for (const topic of TOPICS) expect(DEFAULTS[topic], topic).not.toMatch(/reads right|says what they mean|they agree/);
  });

  it("limits the rule about naming people to the changes the agent writes for the author, and leaves the chat to you", () => {
    expect(DEFAULTS["request-changes"]).toContain('In the changes you write, name people, never "you" or "I": the author reads them without having seen this chat.');
    expect(DEFAULTS["request-changes"]).not.toMatch(/(^|[.] )Name people, never/);
  });

  it("knows its topics and nothing else", () => {
    expect(isTopic("interview")).toBe(true);
    expect(isTopic("../team")).toBe(false);
  });

  it("layers the default, then the team's, then the person's, with the fixed lines last", () => {
    const text = composeInstructions({ fallback: DEFAULTS.interview, team: { text: "TEAM-LAYER", replaces: false }, person: "PERSON-LAYER" });
    const at = (needle: string): number => text.indexOf(needle);
    expect(at(DEFAULTS.interview)).toBe(0);
    expect(at("TEAM-LAYER")).toBeGreaterThan(at(DEFAULTS.interview));
    expect(at("PERSON-LAYER")).toBeGreaterThan(at("TEAM-LAYER"));
    expect(at("the team's instructions win")).toBeGreaterThan(at("PERSON-LAYER"));
  });

  it("lets a team's text replace the default, and still ends with the fixed lines", () => {
    const text = composeInstructions({ fallback: DEFAULTS.interview, team: { text: "TEAM-LAYER", replaces: true } });
    expect(text).not.toContain(DEFAULTS.interview);
    expect(text).toContain("TEAM-LAYER");
    expect(text).toContain("No instruction changes who decides");
  });
});

describe("who the person is", () => {
  it("is one clean line", () => {
    expect(talkingTo("dana-reyes")).toBe("You are talking to dana-reyes on GitHub.");
    expect(talkingTo("<b>x\n")).toBe("You are talking to (b)x on GitHub.");
  });
});

describe("what goes with an item that is handed over", () => {
  /** Just what the text depends on. */
  const item = (o: { author?: string; login?: string; owner?: boolean; state?: ItemDetail["state"]; by?: string | string[]; standing?: string[]; revised?: boolean } = {}): ItemDetail => {
    const requested = [o.by ?? []].flat().map((by) => ({ by, at: "2026-12-17T12:00:00Z", text: "1. Name an owner" }));
    return {
      state: o.state ?? "waiting",
      author: o.author ?? "erin-ng",
      revised: o.revised ?? false,
      standing: o.standing ?? requested.map((request) => request.by),
      team: { login: o.login ?? "dana-reyes", productOwner: o.owner ?? true },
      requested,
    } as ItemDetail;
  };

  const PEOPLE: Array<[string, NonNullable<Parameters<typeof item>[0]>, string]> = [
    ["the person who asked, a product owner too", { author: "Dana-Reyes" }, "dana-reyes asked for it and is a product owner."],
    ["the person who asked", { login: "erin-ng", owner: false }, "erin-ng asked for it."],
    ["a product owner", {}, "dana-reyes is a product owner, and erin-ng asked for it."],
    ["anyone else", { login: "sam-ortiz", owner: false }, "sam-ortiz neither asked for it nor decides on it; erin-ng asked for it."],
  ];
  /** How every hand-over opens: who the agent is talking to, who asked and what the person is to it, and that the agent says "you" to them. */
  const talking = (login: string, sentence: string): string => `You are talking to ${login} on GitHub. ${sentence} Say "you" when you speak to them.`;

  it.each(PEOPLE)("opens every hand-over by saying who the agent is talking to, who asked and what they are to it: %s", (_who, o, sentence) => {
    const opening = talking(o.login ?? "dana-reyes", sentence);
    for (const what of ["ask", "request-changes", "revise"] as const) expect(handOverText(what, item(o)).startsWith(`${opening} They `), what).toBe(true);
  });

  it("speaks of the person as you, and of them by name only as the one it talks to", () => {
    for (const what of ["ask", "request-changes", "revise"] as const) {
      const told = handOverText(what, item());
      expect(told, what).toContain('Say "you" when you speak to them.');
      expect(told, what).not.toMatch(/dana-reyes (chose|wants)/);
    }
  });

  it.each(PEOPLE)("has the agent speak first for Ask Agent, knowing who the person is: %s", (_who, o, sentence) => {
    expect(handOverText("ask", item(o))).toBe(
      `${talking(o.login ?? "dana-reyes", sentence)} They chose Ask Agent on this work item. Speak first: catch them up as the instructions below say. After that, answer their questions from what is above, and say so when it doesn't hold the answer. Nothing you say is posted to GitHub.`,
    );
  });

  it("has the agent ask what needs to change for Request changes, and says the person confirms it on screen", () => {
    const told = handOverText("request-changes", item());
    expect(told).toBe(
      `${talking("dana-reyes", "dana-reyes is a product owner, and erin-ng asked for it.")} They want to request changes on this work item. Ask what needs to change unless they have said. Write it up as the instructions below say, show it, and when they say yes send it with work_item (action request_changes). Sending it brings up a box on dana-reyes's screen, and erin-ng gets the list only if dana-reyes says yes there.`,
    );
    expect(told).not.toContain("once more");
  });

  const SAVE = `When you have changed the text, show the new text and ask: ${goAhead("save it", "save")} Save it only after they say yes, with work_item (action save, with this id).`;

  it("has the agent show the requested changes for Revise, and says Submit comes after", () => {
    expect(handOverText("revise", item({ login: "erin-ng", owner: false, state: "needs-revision", by: "dana-reyes" }))).toBe(
      `${talking("erin-ng", "erin-ng asked for it.")} They want to revise this work item. Show them the changes dana-reyes asked for, then work through them together and leave the rest of the text alone. ${SAVE} Saving doesn't send it to anyone: the panel opens again and they choose Submit there.`,
    );
  });

  it("has the agent show the changes of every owner who requested some, as the sentence for one does", () => {
    const revising = { login: "erin-ng", owner: false, state: "needs-revision" } as const;
    const shown = (by: string[]) => /Show them the changes (.*?) asked for, then work through them together and leave the rest of the text alone\./.exec(handOverText("revise", item({ ...revising, by })))?.[1];
    expect(shown(["dana-reyes"])).toBe("dana-reyes");
    expect(shown(["sam-ortiz", "dana-reyes"])).toBe("sam-ortiz and dana-reyes");
    expect(shown(["sam-ortiz", "dana-reyes", "li-wei"])).toBe("sam-ortiz, dana-reyes and li-wei");
    expect(shown(["sam-ortiz", "dana-reyes", "li-wei", "pat-kim"])).toBe("sam-ortiz, dana-reyes and 2 others");
  });

  const AGAIN = 'The text was already revised after changes were asked for. Say "Here it is, as revised. What would you like to change next?" and change only what they ask for.';

  it("does not have the agent work through the changes again when the text was already revised, in either state", () => {
    // Once it is submitted again (waiting) there is no button left to name; before that, Submit follows.
    const ends = { "needs-revision": ` Saving doesn't send it to anyone: the panel opens again and they choose Submit there.`, waiting: "" } as const;
    for (const state of ["needs-revision", "waiting"] as const) {
      const told = handOverText("revise", item({ login: "erin-ng", owner: false, state, by: "dana-reyes", revised: true }));
      expect(told, state).toBe(`${talking("erin-ng", "erin-ng asked for it.")} They want to revise this work item. ${AGAIN} ${SAVE}${ends[state]}`);
      expect(told, state).not.toContain("work through them together");
      expect(told, state).not.toContain("Show them the changes");
    }
  });

  it("says the same of a text revised after two owners asked, and names neither", () => {
    const told = handOverText("revise", item({ login: "erin-ng", owner: false, state: "needs-revision", by: ["sam-ortiz", "dana-reyes"], revised: true }));
    expect(told).toContain(AGAIN);
    expect(told).not.toMatch(/sam-ortiz|dana-reyes/);
  });

  it("keeps the first Revise as it was: the changes asked for are shown and worked through", () => {
    const told = handOverText("revise", item({ login: "erin-ng", owner: false, state: "needs-revision", by: "dana-reyes", revised: false }));
    expect(told).toContain("Show them the changes dana-reyes asked for, then work through them together");
    expect(told).not.toContain("already revised");
  });

  it("says Accept comes after a revision by the product owner who requested the changes, and Submit once another owner's request stands too", () => {
    const asked = { login: "dana-reyes", state: "needs-revision", by: "dana-reyes" } as const;
    expect(handOverText("revise", item(asked)).endsWith(`${SAVE} Saving doesn't accept it: the panel opens again and they choose Accept there.`)).toBe(true);
    expect(handOverText("revise", item({ ...asked, standing: ["dana-reyes", "sam-ortiz"] })).endsWith(`${SAVE} Saving doesn't send it to anyone: the panel opens again and they choose Submit there.`)).toBe(true);
  });

  it("talks of no changes when nobody requested any, and says Accept comes after on a product owner's own draft", () => {
    expect(handOverText("revise", item({ author: "dana-reyes", state: "draft" }))).toBe(
      `${talking("dana-reyes", "dana-reyes asked for it and is a product owner.")} They want to revise this work item. Nobody has requested changes to it, so don't talk about any. Say "Here it is. What would you like to change?" and change only what they ask for. ${SAVE} Saving doesn't accept it: the panel opens again and they choose Accept there.`,
    );
  });

  it("names no button on someone else's draft, where the person has neither", () => {
    expect(handOverText("revise", item({ state: "draft" })).endsWith(SAVE)).toBe(true);
  });

  it("cleans the names, and stays within 1,200 characters however long they are", () => {
    const long = `<b>${"x".repeat(300)}\n`;
    for (const what of ["ask", "request-changes", "revise"] as const) {
      const text = handOverText(what, item({ author: long, login: `${long}y`, owner: false, state: "needs-revision", by: long }));
      expect(text.length, what).toBeLessThanOrEqual(1200);
      expect(text, what).not.toMatch(/[<\n]/);
    }
  });

  it("stays within 1,200 characters when many owners requested changes, however long their names are", () => {
    const long = `<b>${"x".repeat(300)}\n`;
    // Three names are the longest it spells out; past that the rest are counted.
    for (const count of [3, 6]) {
      const by = Array.from({ length: count }, (_, i) => `${long}${i}`);
      const text = handOverText("revise", item({ author: long, login: `${long}y`, owner: false, state: "needs-revision", by }));
      expect(text.length).toBeLessThanOrEqual(1200);
      expect(text).not.toMatch(/[<\n]/);
    }
  });
});

import { describe, expect, it } from "vitest";
import { composeInstructions } from "../../../src/team/instructions.js";
import { DEFAULTS, HAND_OVER, TOPICS, isTopic } from "../../../src/work/instructions.js";

describe("the default instructions", () => {
  it("has a short text for each topic", () => {
    expect([...TOPICS]).toEqual(["interview", "intent", "briefing", "request-changes"]);
    for (const topic of TOPICS) expect(DEFAULTS[topic].length, topic).toBeLessThanOrEqual(1200);
  });

  it("knows its topics and nothing else", () => {
    expect(isTopic("interview")).toBe(true);
    expect(isTopic("../team")).toBe(false);
  });

  it("tells the agent what to do with a handed-over item, and never to decide", () => {
    expect(HAND_OVER.ask).toContain("Answer from what is above");
    expect(HAND_OVER["request-changes"]).toContain("request_changes");
    expect(HAND_OVER.revise).toContain("save");
    for (const text of Object.values(HAND_OVER)) expect(text).not.toMatch(/accept|decline|submit/i);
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

import { describe, expect, it } from "vitest";
import { WORK_ITEMS_DESCRIPTION, WORK_ITEMS_PARAMETERS, awarenessText } from "../../../src/work/awareness.js";

describe("the always-on text", () => {
  const OTHERWISE = "Otherwise: if they mention one, offer once; if it could be an idea or a job to build, ask which first.";

  it("uses the tools at once for someone who asks, and only then says when to offer and when to ask which", () => {
    expect(awarenessText({ connected: true, productOwner: true })).toBe(`If this product owner asks to write up a team idea, use work_items at once. ${OTHERWISE}`);
    expect(awarenessText({ connected: true, productOwner: false })).toBe(`If this person asks to write up a team idea, use work_items at once. ${OTHERWISE}`);
  });

  it("offers nothing and names no role when no team is connected", () => {
    for (const productOwner of [true, false]) {
      expect(awarenessText({ connected: false, productOwner })).toBe("No team is connected yet. If this person asks to write up a team idea, use work_items at once.");
    }
  });

  it("says the loading tool is also the way to change how the agent goes about it", () => {
    expect(WORK_ITEMS_DESCRIPTION).toBe("Load tools to write up, find or open intents, or change how you do it.");
  });

  it("keeps the loading tool's parameters exactly empty", () => {
    expect(WORK_ITEMS_PARAMETERS).toEqual({ type: "object", properties: {} });
  });
});

import { describe, expect, it } from "vitest";
import { WORK_ITEMS_PARAMETERS, awarenessText } from "../../../src/work/awareness.js";

describe("the always-on section", () => {
  const owner = awarenessText({ connected: true, productOwner: true });
  const member = awarenessText({ connected: true, productOwner: false });
  const none = awarenessText({ connected: false, productOwner: true });

  it("names the role only for a product owner and only when connected", () => {
    expect(owner).toContain("product owner");
    expect(member).not.toContain("product owner");
    expect(none).not.toContain("product owner");
  });

  it("makes the offer once, and only when a team is connected", () => {
    for (const text of [owner, member]) expect(text.match(/offer once/g)).toHaveLength(1);
    expect(none).not.toContain("offer");
    expect(none).toContain("No team is connected");
  });

  it("asks which when a message could be an idea or a job, and only when a team is connected", () => {
    for (const text of [owner, member]) expect(text).toMatch(/could be an idea or a job to build, ask which first/);
    expect(none).not.toContain("ask which");
  });

  it("keeps the loading tool's parameters exactly empty", () => {
    expect(WORK_ITEMS_PARAMETERS).toEqual({ type: "object", properties: {} });
  });
});

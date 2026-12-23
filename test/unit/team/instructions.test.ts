import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_LAYER, composeInstructions, fetchTeamLayers, readPersonLayer, removePersonLayer, writePersonLayer, writeTeamLayer } from "../../../src/team/instructions.js";
import { INSTRUCTIONS_LAST_LINES } from "../../../src/team/words.js";
import { setup } from "./harness.js";

describe("composeInstructions", () => {
  it("is the default, then the team's, then the person's, then the two fixed lines", () => {
    const text = composeInstructions({ fallback: "DEFAULT", team: { text: "TEAM", replaces: false }, person: "PERSON" });
    const at = (part: string): number => text.indexOf(part);
    expect([at("DEFAULT"), at("TEAM"), at("PERSON"), at(INSTRUCTIONS_LAST_LINES)].every((n) => n >= 0)).toBe(true);
    expect(at("DEFAULT")).toBeLessThan(at("TEAM"));
    expect(at("TEAM")).toBeLessThan(at("PERSON"));
    expect(at("PERSON")).toBeLessThan(at(INSTRUCTIONS_LAST_LINES));
    expect(text.endsWith(INSTRUCTIONS_LAST_LINES)).toBe(true);
  });

  it("drops the default when the team's file replaces it", () => {
    const text = composeInstructions({ fallback: "DEFAULT", team: { text: "TEAM", replaces: true }, person: "PERSON" });
    expect(text).not.toContain("DEFAULT");
    expect(text).toContain("TEAM");
    expect(text).toContain("PERSON");
  });

  it("keeps the default when a replacing file is empty", () => {
    expect(composeInstructions({ fallback: "DEFAULT", team: { text: "  \n", replaces: true } })).toContain("DEFAULT");
  });

  it("ends with the fixed lines even with nothing else, and says the team wins and who decides", () => {
    const text = composeInstructions({ fallback: "" });
    expect(text).toBe(INSTRUCTIONS_LAST_LINES);
    expect(text).toMatch(/team's instructions win/);
    expect(text).toMatch(/who decides/);
  });

  it("cuts a layer to its limit and removes control characters but not line breaks", () => {
    const text = composeInstructions({ fallback: "D", team: { text: `a\r\nb\u0007\u202ec${"x".repeat(MAX_LAYER * 2)}`, replaces: false } });
    expect(text).toContain("a\nbc");
    expect(text).not.toMatch(/[\u0007\u202e\r]/);
    expect(text.length).toBeLessThan(MAX_LAYER + 600);
  });
});

describe("the person's layer", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "team-person-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is the file for the topic, or nothing", () => {
    mkdirSync(join(dir, "instructions"));
    writeFileSync(join(dir, "instructions", "plan.md"), "I like short plans.\n");
    writeFileSync(join(dir, "instructions", "empty.md"), " \n");
    expect(readPersonLayer(dir, "plan")).toBe("I like short plans.\n");
    expect(readPersonLayer(dir, "empty")).toBeUndefined();
    expect(readPersonLayer(dir, "missing")).toBeUndefined();
    expect(readPersonLayer(dir, "../settings")).toBeUndefined();
  });
});

describe("writing and removing the person's layer", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "team-person-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is read back as written, and says when it could not be written", () => {
    expect(writePersonLayer(dir, "plan", "Short plans.")).toBe(true);
    expect(readPersonLayer(dir, "plan")).toBe("Short plans.\n");
    expect(writePersonLayer(dir, "../settings", "x")).toBe(false);
    const file = join(dir, "not-a-folder");
    writeFileSync(file, "x");
    expect(writePersonLayer(file, "plan", "x")).toBe(false);
  });

  it("takes only the topic's own file away, and is fine with none being there", () => {
    writePersonLayer(dir, "plan", "Short plans.");
    writePersonLayer(dir, "build", "Small steps.");
    expect(removePersonLayer(dir, "plan")).toBe(true);
    expect(readPersonLayer(dir, "plan")).toBeUndefined();
    expect(readPersonLayer(dir, "build")).toBe("Small steps.\n");
    expect(removePersonLayer(dir, "plan")).toBe(true);
  });

  it("says when it could not be removed", () => {
    expect(removePersonLayer(dir, "../settings")).toBe(false);
    mkdirSync(join(dir, "instructions", "plan.md"), { recursive: true });
    expect(removePersonLayer(dir, "plan")).toBe(false);
  });
});

describe("writing the team's layer", () => {
  it("puts the text under the facts that are there, or on its own", () => {
    expect(writeTeamLayer("New")).toBe("New\n");
    expect(writeTeamLayer("New", { facts: [] })).toBe("New\n");
    expect(writeTeamLayer("One\n\nTwo", { facts: ["# a note", "replaces_default: true"] })).toBe("---\n# a note\nreplaces_default: true\n---\nOne\n\nTwo\n");
  });

  it("takes a text with the line endings of Windows", () => {
    expect(writeTeamLayer("One\r\nTwo")).toBe("One\nTwo\n");
    expect(writeTeamLayer("One\r\nTwo", { facts: ["a: 1"] })).toBe("---\na: 1\n---\nOne\nTwo\n");
  });

  it("writes only what reads back as that text and those facts", () => {
    expect(writeTeamLayer("---\nreplaces_default: true\n---\nNew")).toBeUndefined();
    expect(writeTeamLayer("\ufeff---\na: 1\n---\nNew")).toBeUndefined();
    // Under facts of its own the file has only those, and a line of dashes is text like any other.
    expect(writeTeamLayer("---\na: 1\n---\nNew", { facts: ["b: 2"] })).toBe("---\nb: 2\n---\n---\na: 1\n---\nNew\n");
    expect(writeTeamLayer("--- a line")).toBe("--- a line\n");
  });
});

describe("fetchTeamLayers", () => {
  it("reads each topic from the main branch in one request, with its facts", async () => {
    const { world, src } = setup();
    world.addRepo("Acme/team", {
      access: { casey: "write" },
      files: {
        "team/instructions/plan.md": "---\nreplaces_default: true\n---\nPlan like this.\n",
        "team/instructions/build.md": "Build like that.\n",
        "team/instructions/odd.md": "---\nnote: x\nreplaces_default: 'no'\n---\nOdd.\n",
      },
    });
    const layers = await fetchTeamLayers(src("Acme/team"), ["plan", "build", "odd", "review"]);
    expect(layers.plan).toMatchObject({ text: "Plan like this.\n", replaces: true });
    expect(layers.build).toMatchObject({ text: "Build like that.\n", replaces: false });
    expect(layers.odd).toMatchObject({ text: "Odd.\n", replaces: false });
    expect(layers.review).toBeUndefined();
    expect(layers.plan!.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(world.requests.filter((r) => r.operation === "Instructions")).toHaveLength(1);
  });

  it("has none for a file GitHub cut short, which it sends with no text", async () => {
    const { world, src } = setup();
    const repo = world.addRepo("Acme/team", { access: { casey: "write" }, files: { "team/instructions/plan.md": "Plan.\n", "team/instructions/build.md": "Build.\n" } });
    repo.truncated.add("team/instructions/plan.md");
    const layers = await fetchTeamLayers(src("Acme/team"), ["plan", "build"]);
    expect(layers.plan).toBeUndefined();
    expect(layers.build).toMatchObject({ text: "Build.\n" });
  });

  it("makes no request for no topics, and refuses a name that is not a topic", async () => {
    const { world, src } = setup();
    world.addRepo("Acme/team", { files: {} });
    expect(await fetchTeamLayers(src("Acme/team"), [])).toEqual({});
    await expect(fetchTeamLayers(src("Acme/team"), ['x") { y'])).rejects.toThrow();
    expect(world.requests).toEqual([]);
  });
});

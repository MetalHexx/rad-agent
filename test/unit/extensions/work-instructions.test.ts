import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORK_ITEM } from "../../../src/work/awareness.js";
import { DEFAULTS } from "../../../src/work/instructions.js";
import * as words from "../../../src/work/words.js";
import type { Harness } from "../work/harness.js";
import { buildAgent, connectRegistry, connectedPlace, folderOf, repoState, unreachable, type Options, type Place } from "./work-harness.js";

let place: Place;
let h: Harness;
beforeEach(() => {
  place = connectedPlace();
  h = place.h;
});
afterEach(() => rmSync(place.root, { recursive: true, force: true }));

const workDir = (): string => folderOf(place.root, words.WORK);
const build = (login: string, over?: Options) => buildAgent(place, login, over);
const choose = (label: string) => (options: string[]): string | undefined => options.find((option) => option === label);

describe("the instructions the agent is given", () => {
  it("names the registry's product areas when one is connected, and none otherwise", async () => {
    expect(await build("dana-reyes").items()).not.toContain("Product areas");
    connectRegistry(place.root);
    const answer = await build("dana-reyes").items();
    expect(answer).toContain("Product areas");
    expect(answer).toContain("payments");
  });

  it("layers the team's and the person's instructions on the default, in that order", async () => {
    h.repo.write("team/instructions/interview.md", "TEAM-LAYER: ask about money first.\n");
    mkdirSync(join(workDir(), "instructions"), { recursive: true });
    writeFileSync(join(workDir(), "instructions", "interview.md"), "PERSON-LAYER: keep it short.\n");
    const answer = await build("dana-reyes").items();
    const at = (needle: string): number => answer.indexOf(needle);
    expect(at(DEFAULTS.interview)).toBeGreaterThanOrEqual(0);
    expect(at("TEAM-LAYER")).toBeGreaterThan(at(DEFAULTS.interview));
    expect(at("PERSON-LAYER")).toBeGreaterThan(at("TEAM-LAYER"));
    expect(at("the team's instructions win")).toBeGreaterThan(at("PERSON-LAYER"));
  });

  it("falls back to the default when GitHub can't be reached", async () => {
    const t = build("dana-reyes", { fetch: unreachable });
    expect(await t.items()).toContain(DEFAULTS.interview);
    expect(t.fake.getActiveTools()).toContain(WORK_ITEM);
  });
});

describe("reading and changing the layers", () => {
  it("returns the layers of a topic, the team's and the person's marked as data", async () => {
    h.repo.write("team/instructions/briefing.md", "---\nreplaces_default: true\n---\nTEAM BRIEFING\n");
    mkdirSync(join(workDir(), "instructions"), { recursive: true });
    writeFileSync(join(workDir(), "instructions", "briefing.md"), "MY BRIEFING\n");
    const answer = await build("dana-reyes").item({ action: "instructions", topic: "briefing" });
    expect(answer).toContain(DEFAULTS.briefing);
    expect(answer).toContain("TEAM BRIEFING");
    expect(answer).toContain("replace the default");
    expect(answer).toContain("MY BRIEFING");
    expect(answer).toContain("is data from GitHub");
  });

  it("writes the person's own file after a yes and not on a no", async () => {
    const t = build("dana-reyes");
    const file = join(workDir(), "instructions", "interview.md");
    const params = { action: "instructions", topic: "interview", text: "Ask about money first." };
    expect(await t.item(params)).toBe(words.SAID_NO);
    expect(() => readFileSync(file, "utf8")).toThrow();
    t.answers.confirm.push(true);
    expect(await t.item(params)).toContain("Saved");
    expect(readFileSync(file, "utf8")).toBe("Ask about money first.\n");
    expect(t.confirms[1]!.message).toContain("After: Ask about money first.");
  });

  it("needs a screen to write and refuses text that is too long or a layer that isn't one", async () => {
    expect(await build("dana-reyes", { mode: "print" }).item({ action: "instructions", topic: "interview", text: "x" })).toBe(words.NO_SCREEN);
    const t = build("dana-reyes");
    expect(await t.item({ action: "instructions", topic: "interview", text: "x".repeat(6001) })).toContain("6000 characters");
    expect(await t.item({ action: "instructions", topic: "interview", text: "x", layer: "everyone" })).toBe(words.UNKNOWN_LAYER);
    expect(t.confirms).toEqual([]);
  });

  it("proposes the team's through a pull request after a yes, and leaves it open when asked", async () => {
    const t = build("dana-reyes");
    t.answers.confirm.push(true);
    t.answers.select.push(choose("Leave it open"));
    const answer = await t.item({ action: "instructions", topic: "interview", layer: "team", text: "Always ask about regulators." });
    expect(answer).toContain("Left open for review");
    expect(h.repo.pulls).toHaveLength(1);
    expect(h.repo.pulls[0]!.state).toBe("open");
    expect(h.repo.file("team/instructions/interview.md")).toBeUndefined();
  });

  it("lets a product owner merge the team's change at once", async () => {
    const t = build("dana-reyes");
    t.answers.confirm.push(true);
    t.answers.select.push(choose("Merge it now"));
    expect(await t.item({ action: "instructions", topic: "intent", layer: "team", text: "Add a section on regulators." })).toContain("Merged");
    expect(h.repo.file("team/instructions/intent.md")).toContain("regulators");
  });

  it("proposes nothing on a no", async () => {
    const t = build("dana-reyes");
    const before = repoState(h);
    expect(await t.item({ action: "instructions", topic: "interview", layer: "team", text: "x" })).toBe(words.SAID_NO);
    expect(repoState(h)).toBe(before);
  });
});

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TEAM, writeSeen } from "../../../src/team/settings.js";
import { WORK_ITEM } from "../../../src/work/awareness.js";
import * as layerWords from "../../../src/work/instruction-words.js";
import { DEFAULTS } from "../../../src/work/instructions.js";
import { NO_SCREEN, SAID_NO, WORK } from "../../../src/work/words.js";
import { REPO, type Harness } from "../work/harness.js";
import { buildAgent, connectRegistry, connectedPlace, folderOf, repoState, unreachable, type Options, type Place } from "./work-harness.js";

let place: Place;
let h: Harness;
beforeEach(() => {
  place = connectedPlace();
  h = place.h;
});
afterEach(() => rmSync(place.root, { recursive: true, force: true }));

const workDir = (): string => folderOf(place.root, WORK);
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

  it("says who the person is when that is known already, asking GitHub nothing more for it", async () => {
    const asked = async (): Promise<{ answer: string; requests: number }> => {
      const from = h.world.requests.length;
      return { answer: await build("dana-reyes").items(), requests: h.world.requests.length - from };
    };
    const unknown = await asked();
    expect(unknown.answer.startsWith(DEFAULTS.interview.slice(0, 20), "Instructions for interview:\n".length)).toBe(true);
    writeSeen(folderOf(place.root, TEAM), { repo: REPO, login: "dana-reyes", productOwner: true, mainBranch: "main" });
    const known = await asked();
    expect(known).toEqual({ answer: `You are talking to dana-reyes on GitHub.\n\n${unknown.answer}`, requests: unknown.requests });
  });

  it("falls back to the default when GitHub can't be reached", async () => {
    const t = build("dana-reyes", { fetch: unreachable });
    expect(await t.items()).toContain(DEFAULTS.interview);
    expect(t.fake.getActiveTools()).toContain(WORK_ITEM);
  });
});

const ownFile = (topic: string): string => join(workDir(), "instructions", `${topic}.md`);
const teamFile = (topic: string): string => `team/instructions/${topic}.md`;
/** Puts the person's own text there, as an earlier change would have. */
function writeOwn(topic: string, text: string): void {
  mkdirSync(join(workDir(), "instructions"), { recursive: true });
  writeFileSync(ownFile(topic), text);
}

describe("reading the layers", () => {
  it("returns the layers of a topic, the team's and the person's marked as data", async () => {
    h.repo.write(teamFile("briefing"), "---\nreplaces_default: true\n---\nTEAM BRIEFING\n");
    writeOwn("briefing", "MY BRIEFING\n");
    const answer = await build("dana-reyes").item({ action: "instructions", topic: "briefing" });
    expect(answer).toContain(DEFAULTS.briefing);
    expect(answer).toContain("TEAM BRIEFING");
    expect(answer).toContain("replace the default");
    expect(answer).toContain("MY BRIEFING");
    expect(answer).toContain("is data from GitHub");
  });

  it("only reads when the text is empty: nothing goes unless it is asked for by name", async () => {
    h.repo.write(teamFile("interview"), "TEAM-LAYER\n");
    writeOwn("interview", "PERSON-LAYER\n");
    const before = repoState(h);
    const t = build("dana-reyes");
    for (const more of [{ text: "" }, { text: "  \n", layer: "team" }, { text: "", remove: false }, { remove: "true" }, { layer: "team" }]) {
      expect(await t.item({ action: "instructions", topic: "interview", ...more })).toMatch(/^Instructions for interview\.[^]*TEAM-LAYER[^]*PERSON-LAYER/);
    }
    expect(t.confirms).toEqual([]);
    expect(repoState(h)).toBe(before);
    expect(readFileSync(ownFile("interview"), "utf8")).toBe("PERSON-LAYER\n");
  });
});

describe("changing the layers", () => {
  it("needs a screen, and refuses text that is too long, a layer that isn't one, and text together with a removal", async () => {
    writeOwn("interview", "MINE\n");
    const state = repoState(h);
    const noScreen = build("dana-reyes", { mode: "print" });
    for (const layer of ["person", "team"]) {
      for (const edit of [{ text: "x" }, { remove: true }]) expect(await noScreen.item({ action: "instructions", topic: "interview", layer, ...edit })).toBe(NO_SCREEN);
    }
    const t = build("dana-reyes");
    const change = (params: Record<string, unknown>) => t.item({ action: "instructions", topic: "interview", ...params });
    expect(await change({ text: "x".repeat(6001) })).toContain("6000 characters");
    expect(await change({ text: "x", layer: "everyone" })).toBe(layerWords.UNKNOWN_LAYER);
    expect(await change({ remove: true, layer: "everyone" })).toBe(layerWords.UNKNOWN_LAYER);
    for (const layer of ["person", "team"]) expect(await change({ remove: true, text: "x", layer })).toBe(layerWords.TEXT_OR_REMOVE);
    expect(t.confirms).toEqual([]);
    expect(repoState(h)).toBe(state);
    expect(readFileSync(ownFile("interview"), "utf8")).toBe("MINE\n");
  });

  describe("the person's own", () => {
    const add = { action: "instructions", topic: "interview", text: "Ask about money first." };
    const remove = { action: "instructions", topic: "interview", remove: true };

    it("adds after a yes and not on a no, and shows what is there the next time", async () => {
      const t = build("dana-reyes");
      expect(await t.item(add)).toBe(SAID_NO);
      expect(existsSync(ownFile("interview"))).toBe(false);
      t.answers.confirm.push(true, true);
      expect(await t.item(add)).toBe("Saved. Your agent will follow this from the next chat you start.");
      expect(readFileSync(ownFile("interview"), "utf8")).toBe("Ask about money first.\n");
      expect(await t.item({ ...add, text: "Ask about time first." })).toBe(layerWords.OWN_SAVED);
      expect(t.confirms.slice(1)).toEqual([
        { title: "Add to your own instructions for interviewing?", message: "The standard instructions stay. This is added for your agent only:\nAsk about money first." },
        { title: "Change your own instructions for interviewing?", message: "The standard instructions stay.\nNow:\nAsk about money first.\nAfter:\nAsk about time first." },
      ]);
    });

    it("says that the team's replace the standard ones only when its file says so and holds anything", async () => {
      h.repo.write(teamFile("interview"), "---\nreplaces_default: true\n---\nTEAM\n");
      h.repo.write(teamFile("intent"), "---\nreplaces_default: true\n---\n");
      const t = build("dana-reyes");
      await t.item(add);
      await t.item({ ...add, topic: "intent" });
      expect(t.confirms.map((asked) => asked.message.split(". ")[0])).toEqual(["The team's instructions replace the standard ones", "The standard instructions stay"]);
    });

    it("can be added to while GitHub can't be reached", async () => {
      const t = build("dana-reyes", { fetch: unreachable });
      t.answers.confirm.push(true);
      expect(await t.item(add)).toBe(layerWords.OWN_SAVED);
    });

    it("says so when the file can't be written", async () => {
      mkdirSync(workDir(), { recursive: true });
      writeFileSync(join(workDir(), "instructions"), "a file where the folder should be");
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      expect(await t.item(add)).toBe(layerWords.COULDNT_CHANGE_FILE);
    });

    it("removes everything that was added after a yes and nothing on a no, without asking GitHub", async () => {
      writeOwn("interview", "PERSON-LAYER\n");
      writeOwn("intent", "OTHER TOPIC\n");
      const t = build("dana-reyes", { fetch: unreachable });
      expect(await t.item(remove)).toBe(SAID_NO);
      expect(await t.items()).toContain("PERSON-LAYER");
      t.answers.confirm.push(true);
      expect(await t.item({ ...remove, text: "" })).toBe("Removed. Your agent will stop following it from the next chat you start.");
      expect(t.confirms.at(-1)).toEqual({ title: "Remove your own instructions for interviewing?", message: "Your agent goes back to the standard ones and the team's.\nRemoved:\nPERSON-LAYER" });
      expect(existsSync(ownFile("interview"))).toBe(false);
      const now = await build("dana-reyes").items();
      expect(now).not.toContain("PERSON-LAYER");
      expect(now).toContain("OTHER TOPIC");
    });

    it("says there is nothing to remove, and asks nothing", async () => {
      const t = build("dana-reyes");
      expect(await t.item(remove)).toBe("The person has added nothing for interviewing, so there is nothing to remove.");
      expect(t.confirms).toEqual([]);
    });
  });

  describe("the team's", () => {
    const add = { action: "instructions", topic: "intent", layer: "team", text: "Name who tests it." };
    const remove = { action: "instructions", topic: "intent", layer: "team", remove: true };
    /** A change and a removal of the text that is there: they take the same way. */
    const EITHER = [
      ["a change", add],
      ["a removal", remove],
    ] as const;
    const approve = choose("Approve it now");
    const leave = choose("Leave it for review");
    const PULL = "https://github.com/Acme/team/pull/1";
    const SENT = `Sent for review: ${PULL}. It takes effect once a product owner approves it.`;

    it("adds through a pull request after a yes, and leaves it for review when asked", async () => {
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      t.answers.select.push(leave);
      expect(await t.item(add)).toBe(SENT);
      expect(t.titles()).toEqual([`The change is on GitHub for review: ${PULL}`]);
      expect(t.confirms).toEqual([
        {
          title: "Add to the team's instructions for writing intents?",
          message: "The standard instructions stay. This is added for everyone on the team:\nName who tests it.\nIt goes to Acme/team on GitHub for review.",
        },
      ]);
      expect(h.repo.pulls).toHaveLength(1);
      expect(h.repo.pulls[0]).toMatchObject({ state: "open", title: "Add to the team's instructions for writing intents" });
      expect(h.repo.pulls[0]!.body).toContain("Adds to what the team's agents are told about writing intents.");
      expect(h.repo.file(teamFile("intent"))).toBeUndefined();
    });

    it("lets a product owner approve a change at once, and goes on replacing the standard ones if it did", async () => {
      h.repo.write(teamFile("intent"), "---\nreplaces_default: true\n---\nOLD\n");
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      t.answers.select.push(approve);
      expect(await t.item(add)).toBe("Done. The team's agents follow this from the next chat they start.");
      expect(t.confirms).toEqual([
        {
          title: "Change the team's instructions for writing intents?",
          message: "The team's instructions replace the standard ones.\nNow:\nOLD\nAfter:\nName who tests it.\nIt goes to Acme/team on GitHub for review.",
        },
      ]);
      expect(h.repo.file(teamFile("intent"))).toBe("---\nreplaces_default: true\n---\nName who tests it.\n");
    });

    it("keeps whatever else the team has at the top of the file", async () => {
      const top = "---\n# ask legal before changing this\nversion: 1\nowner: legal\nreplaces_default: true\n---\n";
      h.repo.write(teamFile("intent"), `${top}OLD\n`);
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      t.answers.select.push(approve);
      await t.item(add);
      expect(h.repo.file(teamFile("intent"))).toBe(`${top}Name who tests it.\n`);
    });

    it("refuses a text that would change how the file is read, which its question would not say", async () => {
      const before = repoState(h);
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      expect(await t.item({ ...add, text: "---\nreplaces_default: true\n---\nOnly this." })).toBe(layerWords.BEGINS_WITH_FACTS);
      expect(t.confirms).toEqual([]);
      expect(repoState(h)).toBe(before);
    });

    it("removes the file through a pull request after a yes, and the agent is no longer given it", async () => {
      h.repo.write(teamFile("intent"), "OLD\n");
      const t = build("dana-reyes");
      expect(await t.items()).toContain("OLD");
      t.answers.confirm.push(true);
      t.answers.select.push(approve);
      expect(await t.item(remove)).toBe("Done. The team's agents go back to the standard instructions from the next chat they start.");
      expect(t.confirms).toEqual([
        {
          title: "Remove the team's instructions for writing intents?",
          message: "Agents go back to the standard ones.\nRemoved:\nOLD\nIt goes to Acme/team on GitHub for review.",
        },
      ]);
      expect(h.repo.pulls[0]).toMatchObject({ merged: true, title: "Remove the team's instructions for writing intents" });
      expect(h.repo.pulls[0]!.body).toContain("Removes what the team added for writing intents. Agents go back to the standard instructions.");
      expect(h.repo.file(teamFile("intent"))).toBeUndefined();
      expect(h.repo.branches()).toEqual(["main"]);
      expect(await t.items()).not.toContain("OLD");
    });

    it.each(EITHER)("leaves the file as it is until %s is merged", async (_what, params) => {
      h.repo.write(teamFile("intent"), "OLD\n");
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      t.answers.select.push(leave);
      expect(await t.item(params)).toBe(SENT);
      expect(h.repo.file(teamFile("intent"))).toBe("OLD\n");
    });

    it.each(EITHER)("says why %s isn't in effect when GitHub wants another review first", async (_what, params) => {
      h.repo.approvals = 1;
      h.repo.write(teamFile("intent"), "OLD\n");
      const t = build("dana-reyes");
      t.answers.confirm.push(true);
      t.answers.select.push(approve);
      expect(await t.item(params)).toBe(`The change is waiting for a review from another product owner.\nThe change is here: ${PULL}`);
      expect(h.repo.file(teamFile("intent"))).toBe("OLD\n");
    });

    it.each(EITHER)("proposes nothing on a no to %s", async (_what, params) => {
      h.repo.write(teamFile("intent"), "OLD\n");
      const before = repoState(h);
      const t = build("dana-reyes");
      expect(await t.item(params)).toBe(SAID_NO);
      expect(t.confirms).toHaveLength(1);
      expect(repoState(h)).toBe(before);
    });

    it.each(EITHER)("tells someone who isn't a product owner who can approve %s, and doesn't ask them to", async (_what, params) => {
      h.repo.write(teamFile("intent"), "OLD\n");
      const t = build("erin-ng");
      t.answers.confirm.push(true);
      expect(await t.item(params)).toBe(`Sent for review: ${PULL}. It takes effect once a product owner approves it: @dana-reyes or @sam-ortiz.`);
      expect(t.titles()).toEqual([]);
      expect(h.repo.pulls[0]).toMatchObject({ state: "open", author: "erin-ng", requested: ["dana-reyes", "sam-ortiz"] });
    });

    it.each(EITHER)("opens nothing for %s when the file changed since it was shown", async (_what, params) => {
      h.repo.write(teamFile("intent"), "OLD\n");
      const t = build("dana-reyes");
      t.fake.confirm.mockImplementationOnce(async () => {
        h.repo.write(teamFile("intent"), "SOMEONE ELSE'S\n");
        return true;
      });
      expect(await t.item(params)).toBe("The team's instructions for writing intents changed since they were shown, so nothing was changed. Read them again first.");
      expect(h.repo.file(teamFile("intent"))).toBe("SOMEONE ELSE'S\n");
      expect(h.repo.branches()).toEqual(["main"]);
      expect(h.repo.pulls).toEqual([]);
    });

    it.each([
      ["no file", undefined],
      ["an empty file", "---\nreplaces_default: true\n---\n"],
    ])("says there is nothing to remove with %s, and asks nothing", async (_what, text) => {
      if (text !== undefined) h.repo.write(teamFile("intent"), text);
      const before = repoState(h);
      const t = build("dana-reyes");
      expect(await t.item(remove)).toBe("The team has added nothing for writing intents, so there is nothing to remove.");
      expect(t.confirms).toEqual([]);
      expect(repoState(h)).toBe(before);
    });

    it("says that text is still in the chat when GitHub can't be reached, and nothing of it for a removal", async () => {
      const t = build("dana-reyes", { fetch: unreachable });
      expect(await t.item(add)).toBe("Couldn't read the team's instructions: couldn't reach GitHub. The text is still in the chat, so nothing is lost.");
      expect(await t.item(remove)).toBe("Couldn't read the team's instructions: couldn't reach GitHub.");
      expect(t.confirms).toEqual([]);
    });
  });
});

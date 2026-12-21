import { describe, expect, it } from "vitest";
import { changeMessage, changeSummary, changeTitle, changedSinceShown, nothingToRemove, teamDone, type LayerChange } from "../../../src/work/instruction-words.js";
import { TOPICS } from "../../../src/work/instructions.js";

const repo = "Acme/team";
const [before, after] = ["Ask at most two questions.\n", "Ask at most three questions."];
const own = (over: Partial<LayerChange>): LayerChange => ({ topic: "interview", ...over });
const team = (over: Partial<LayerChange>): LayerChange => ({ topic: "interview", repo, ...over });

describe("the question before the agent's instructions change", () => {
  it("says what is added, for whom, and that the standard ones stay, when nothing was added yet", () => {
    expect(changeTitle(own({ after }))).toBe("Add to your own instructions for interviewing");
    expect(changeMessage(own({ after }), false)).toBe("The standard instructions stay. This is added for your agent only:\nAsk at most three questions.");
    expect(changeTitle(team({ after }))).toBe("Add to the team's instructions for interviewing");
    expect(changeMessage(team({ after }), false)).toBe("The standard instructions stay. This is added for everyone on the team:\nAsk at most three questions.\nIt goes to Acme/team on GitHub for review.");
  });

  it("shows how it reads now and after when something is there already", () => {
    const shown = "The standard instructions stay.\nNow:\nAsk at most two questions.\nAfter:\nAsk at most three questions.";
    expect(changeTitle(own({ before, after }))).toBe("Change your own instructions for interviewing");
    expect(changeMessage(own({ before, after }), false)).toBe(shown);
    expect(changeTitle(team({ before, after }))).toBe("Change the team's instructions for interviewing");
    expect(changeMessage(team({ before, after }), false)).toBe(`${shown}\nIt goes to Acme/team on GitHub for review.`);
  });

  it("says that the team's replace the standard ones when they do", () => {
    const lead = "The team's instructions replace the standard ones.";
    expect(changeMessage(own({ after }), true).startsWith(`${lead} This is added for your agent only:\n`)).toBe(true);
    expect(changeMessage(team({ before, after }), true).startsWith(`${lead}\nNow:\n`)).toBe(true);
  });

  it("says what the agent goes back to, and shows what goes, when it is removed", () => {
    expect(changeTitle(own({ before }))).toBe("Remove your own instructions for interviewing");
    expect(changeMessage(own({ before }), false)).toBe("Your agent goes back to the standard ones and the team's.\nRemoved:\nAsk at most two questions.");
    expect(changeTitle(team({ before }))).toBe("Remove the team's instructions for interviewing");
    expect(changeMessage(team({ before }), true)).toBe("Agents go back to the standard ones.\nRemoved:\nAsk at most two questions.\nIt goes to Acme/team on GitHub for review.");
  });

  it("says how much of a long text it leaves out, and nothing of one that fits", () => {
    expect(changeMessage(own({ after: "a".repeat(800) }), false).endsWith("a".repeat(800))).toBe(true);
    const long = changeMessage(team({ after: `${"a".repeat(800)}${"z".repeat(5200)}` }), false);
    expect(long).toContain(`${"a".repeat(800)}...\n(5200 more characters are not shown here.)\n`);
    expect(long).not.toContain("z");
  });

  it("has a readable name for each topic", () => {
    expect(TOPICS.map((topic) => changeTitle({ topic, before }).replace("Remove your own instructions for ", ""))).toEqual(["interviewing", "writing intents", "catching people up", "requesting changes"]);
  });
});

describe("the rest of what is said about a change", () => {
  it("says on GitHub what it does", () => {
    expect(changeSummary(team({ after }))).toBe("Adds to what the team's agents are told about interviewing.");
    expect(changeSummary(team({ before, after }))).toBe("Changes what the team's agents are told about interviewing.");
    expect(changeSummary(team({ before }))).toBe("Removes what the team added for interviewing. Agents go back to the standard instructions.");
  });

  it("says when the team's agents follow it once it is merged", () => {
    const follow = "Done. The team's agents follow this from the next chat they start.";
    expect(teamDone(team({ after }))).toBe(follow);
    expect(teamDone(team({ before, after }))).toBe(follow);
    expect(teamDone(team({ before }))).toBe("Done. The team's agents go back to the standard instructions from the next chat they start.");
  });

  it("says so when there is nothing to remove, and when the team's text changed meanwhile", () => {
    expect(nothingToRemove(own({}))).toBe("The person has added nothing for interviewing, so there is nothing to remove.");
    expect(nothingToRemove(team({}))).toBe("The team has added nothing for interviewing, so there is nothing to remove.");
    expect(changedSinceShown("briefing")).toBe("The team's instructions for catching people up changed since they were shown, so nothing was changed. Read them again first.");
  });
});

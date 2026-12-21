import { describe, expect, it } from "vitest";
import { changeDone, changeMessage, changeQuestion, changeSummary, changeTitle, needsAccess, type PersonChange } from "../../../src/team/change-words.js";

const REPO = "Acme/team";
const OWNER = ["product-owner"];
const sam = (place: Pick<PersonChange, "before" | "after">): PersonChange => ({ name: "Sam Ortiz", github: "sam-ortiz", ...place });

describe("a change to one person's place on the team", () => {
  it.each([
    [
      "joining as a team member",
      sam({ after: [] }),
      "Add Sam Ortiz (@sam-ortiz) to the team",
      "Now: not on the team\nAfter: team member",
      "Sam Ortiz (@sam-ortiz) joins the team as a team member.",
      "Done. Sam Ortiz is on the team.",
    ],
    [
      "joining as a product owner",
      sam({ after: OWNER }),
      "Add Sam Ortiz (@sam-ortiz) to the team as a product owner",
      "Now: not on the team\nAfter: product owner",
      "Sam Ortiz (@sam-ortiz) joins the team as a product owner.",
      "Done. Sam Ortiz is on the team as a product owner.",
    ],
    [
      "becoming a product owner",
      sam({ before: [], after: OWNER }),
      "Make Sam Ortiz (@sam-ortiz) a product owner",
      "Now: team member\nAfter: product owner",
      "Sam Ortiz (@sam-ortiz) goes from team member to product owner.",
      "Done. Sam Ortiz is now a product owner.",
    ],
    [
      "no longer being a product owner",
      sam({ before: ["qa", ...OWNER], after: ["qa"] }),
      "Remove Sam Ortiz (@sam-ortiz) as a product owner",
      "Now: qa, product owner\nAfter: qa",
      "Sam Ortiz (@sam-ortiz) goes from qa, product owner to qa.",
      "Done. Sam Ortiz is no longer a product owner.",
    ],
    [
      "leaving",
      sam({ before: OWNER }),
      "Remove Sam Ortiz (@sam-ortiz) from the team",
      "Now: product owner\nAfter: not on the team",
      "Sam Ortiz (@sam-ortiz) leaves the team. Until now: product owner.",
      "Done. Sam Ortiz is no longer on the team.",
    ],
    [
      "other roles",
      sam({ before: [], after: ["qa", "design"] }),
      "Change the roles of Sam Ortiz (@sam-ortiz)",
      "Now: team member\nAfter: qa, design",
      "Sam Ortiz (@sam-ortiz) goes from team member to qa, design.",
      "Done. Sam Ortiz's roles are now: qa, design.",
    ],
    [
      "the product owner's role and another one at once, so that neither is left out",
      sam({ before: ["qa"], after: OWNER }),
      "Change the roles of Sam Ortiz (@sam-ortiz)",
      "Now: qa\nAfter: product owner",
      "Sam Ortiz (@sam-ortiz) goes from qa to product owner.",
      "Done. Sam Ortiz's roles are now: product owner.",
    ],
  ])("has its own words for %s", (_what, change, title, places, summary, done) => {
    expect(changeTitle(change)).toBe(title);
    expect(changeQuestion(change, "dana-reyes")).toBe(`${title}?`);
    expect(changeMessage(change, REPO)).toBe(`This sends the change to Acme/team on GitHub for review.\n${places}`);
    expect(changeSummary(change)).toBe(summary);
    expect(changeDone(change)).toBe(done);
  });

  it("asks people who add themselves about \"you\", and names them on GitHub", () => {
    expect(changeQuestion(sam({ after: [] }), "SAM-ortiz")).toBe("Add you to the team?");
    expect(changeTitle(sam({ after: [] }))).toBe("Add Sam Ortiz (@sam-ortiz) to the team");
    expect(changeQuestion(sam({ before: OWNER }), "sam-ortiz")).toBe("Remove Sam Ortiz (@sam-ortiz) from the team?");
  });

  it("says which account it is when the name is another, and only once when it isn't", () => {
    expect(changeQuestion({ name: "Sam Ortiz", github: "samortiz-evil", before: [], after: OWNER }, "dana-reyes")).toBe("Make Sam Ortiz (@samortiz-evil) a product owner?");
    expect(changeQuestion({ name: "Sam-Ortiz", github: "sam-ortiz", before: [], after: OWNER }, "dana-reyes")).toBe("Make Sam-Ortiz a product owner?");
  });

  it("uses the GitHub name when there is no other, and shows a name from the file as one clean line", () => {
    expect(changeTitle({ name: "", github: "sam-ortiz", after: [] })).toBe("Add sam-ortiz to the team");
    expect(changeTitle({ name: "Sam\n<b>\u202eOrtiz", github: "sam-ortiz", after: [] })).toBe("Add Sam (b)Ortiz (@sam-ortiz) to the team");
  });

  it("says who still needs access, and where that is given", () => {
    expect(needsAccess("sam-ortiz", REPO)).toBe("sam-ortiz also needs access to Acme/team on GitHub: https://github.com/Acme/team/settings/access");
  });
});

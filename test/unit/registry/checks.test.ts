import { describe, expect, it } from "vitest";
import {
  checkDescription,
  checkDomain,
  checkRepo,
  checkRepoEdit,
  problemsAnswer,
  slugFor,
  slugify,
  type RepoDraft,
  type RepoFields,
} from "../../../src/registry/checks.js";
import { indexRegistry } from "../../../src/registry/tree.js";
import { HOSTILE, impactRegistry, toRegistry } from "../../support/registry-fixtures.js";

const index = indexRegistry(toRegistry(impactRegistry));
const good: RepoDraft = {
  name: "widget",
  github: "Me/widget",
  remote: "https://github.com/Me/widget",
  defaultBranch: "main",
  description: "A widget",
  domain: "payments",
};
const fields = (problems: Array<{ field: string }>): string[] => problems.map((problem) => problem.field);

describe("checkDescription", () => {
  it("accepts a one-line description, and 500 characters exactly", () => {
    expect(checkDescription("  Fine.  ")).toEqual([]);
    expect(checkDescription("x".repeat(500))).toEqual([]);
  });

  it("gives the numbers for an over-long one", () => {
    expect(checkDescription("x".repeat(612))).toEqual([
      {
        field: "description",
        fix: "612 characters, over Rad Agent's limit of 500. Shorten it, keeping the key point in the first 160 characters, which is all lists and search show.",
      },
    ]);
  });

  it("counts code points, not code units", () => {
    expect(checkDescription("\u{1F600}".repeat(500))).toEqual([]);
  });

  it("refuses empty, multi-line, and invisible characters", () => {
    expect(fields(checkDescription("   "))).toEqual(["description"]);
    expect(fields(checkDescription("one\ntwo"))).toEqual(["description"]);
    expect(fields(checkDescription("one\u2028two"))).toEqual(["description"]);
    for (const hidden of ["a\u202eb", "a\u200bb", "a\u0007b", "a\u{E0041}b"]) {
      expect(fields(checkDescription(hidden))).toEqual(["description"]);
    }
  });
});

describe("checkRepo", () => {
  it("accepts a good draft", () => {
    expect(checkRepo(good, index)).toEqual([]);
  });

  it("names the field for each broken rule", () => {
    const cases: Array<[Partial<RepoDraft>, string]> = [
      [{ name: "Widget" }, "name"],
      [{ name: "wid--get" }, "name"],
      [{ name: "x".repeat(201) }, "name"],
      [{ name: "pay-api" }, "name"],
      [{ name: "PAYMENTS" }, "name"],
      [{ github: "nope" }, "github"],
      [{ github: "Me/widget.git", remote: "https://github.com/Me/widget.git" }, "github"],
      [{ github: "Acme/pay-api", remote: "https://github.com/Acme/pay-api" }, "github"],
      [{ github: "Me/other" }, "github"],
      [{ remote: "https://gitlab.com/Me/widget" }, "remote"],
      [{ defaultBranch: "" }, "default_branch"],
      [{ defaultBranch: "has space" }, "default_branch"],
      [{ defaultBranch: "main\u202e" }, "default_branch"],
      [{ description: "a\nb" }, "description"],
      [{ domain: "nowhere" }, "domain"],
      [{ domain: "acme" }, "domain"],
      [{ domain: "payments-prod" }, "domain"],
    ];
    for (const [change, field] of cases) {
      expect(fields(checkRepo({ ...good, ...change }, index)), JSON.stringify(change)).toContain(field);
    }
  });

  it("names the owner-name fallback when the name is taken", () => {
    const [problem] = checkRepo({ ...good, name: "ledger" }, index);
    expect(problem).toMatchObject({ field: "name" });
    expect(problem!.fix).toContain("me-widget");
  });

  it("accepts a github that agrees with an ssh remote, whatever the case", () => {
    expect(checkRepo({ ...good, remote: "git@github.com:ME/WIDGET.git" }, index)).toEqual([]);
  });
});

describe("checkRepoEdit", () => {
  const current: RepoFields = { name: "pay-api", github: "Acme/pay-api", remote: "https://github.com/Acme/pay-api", defaultBranch: "main", description: "x".repeat(612) };

  it("checks only the fields being changed", () => {
    expect(checkRepoEdit(current, { defaultBranch: "develop" }, index)).toEqual([]);
    expect(fields(checkRepoEdit(current, { defaultBranch: "" }, index))).toEqual(["default_branch"]);
    expect(fields(checkRepoEdit(current, { description: "x".repeat(501) }, index))).toEqual(["description"]);
  });

  it("does not count the repo against itself, and checks agreement with the other field", () => {
    expect(checkRepoEdit(current, { github: "ACME/pay-api" }, index)).toEqual([]);
    expect(fields(checkRepoEdit(current, { github: "Acme/ledger" }, index))).toContain("github");
    expect(fields(checkRepoEdit(current, { github: "Me/other" }, index))).toEqual(["github"]);
    expect(fields(checkRepoEdit(current, { remote: "https://github.com/Acme/other" }, index))).toEqual(["remote"]);
    expect(checkRepoEdit(current, { github: "Me/other", remote: "git@github.com:Me/other.git" }, index)).toEqual([]);
  });
});

describe("checkDomain", () => {
  const draft = { name: "mine", umbrella: "acme", description: "A domain", ownerTeam: "acme/team" };

  it("accepts a good draft, and finds the umbrella ignoring case", () => {
    expect(checkDomain(draft, index)).toEqual([]);
    expect(checkDomain({ ...draft, umbrella: "ACME" }, index)).toEqual([]);
  });

  it("names the field for each broken rule", () => {
    expect(fields(checkDomain({ ...draft, name: "Mine" }, index))).toEqual(["name"]);
    expect(fields(checkDomain({ ...draft, name: "payments" }, index))).toEqual(["name"]);
    expect(fields(checkDomain({ ...draft, umbrella: "payments" }, index))).toEqual(["umbrella"]);
    expect(fields(checkDomain({ ...draft, ownerTeam: "no spaces/here" }, index))).toEqual(["owner_team"]);
    expect(fields(checkDomain({ ...draft, description: "" }, index))).toEqual(["description"]);
  });
});

describe("names", () => {
  it("slugifies runs of other characters to one hyphen and trims the edges", () => {
    expect(slugify("  My_Repo.js! ")).toBe("my-repo-js");
    expect(slugify("---")).toBe("");
  });

  it("uses the repo's name, else owner-name, else none", () => {
    expect(slugFor("Me/Widget", index)).toBe("widget");
    expect(slugFor("Me/Ledger", index)).toBe("me-ledger");
    expect(slugFor("Me/Pay-API", index)).toBe("me-pay-api");
    expect(slugFor("Me/...", index)).toBe("me");
    expect(slugFor("---/---", index)).toBeUndefined();
    expect(slugFor("Acme/ledger", indexRegistry(toRegistry({ ...impactRegistry, repos: { ...(impactRegistry.repos as object), "acme-ledger": (impactRegistry.repos as Record<string, unknown>).ledger } })))).toBeUndefined();
  });
});

describe("problemsAnswer", () => {
  it("lists one line per problem under the fixed heading", () => {
    expect(problemsAnswer([{ field: "name", fix: "bad" }, { field: "github", fix: "worse" }])).toBe(
      "Nothing was saved. Fix these and call again:\n- name: bad\n- github: worse",
    );
  });

  it("sanitizes anything echoed", () => {
    const answer = problemsAnswer([{ field: "name", fix: HOSTILE }]);
    expect(answer.split("\n")).toHaveLength(2);
    expect(answer).not.toMatch(/[<>"\u0007\u202e\u200b]/);
  });
});

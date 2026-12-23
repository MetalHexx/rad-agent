import { describe, expect, it } from "vitest";
import { PRODUCT_OWNER, editTeamFile, isProductOwner, membersCalled, newTeamFile, productOwners, readTeamFile, type Member } from "../../../src/team/team-file.js";
import { TEAM_YML } from "./harness.js";

const read = (text: string) => {
  const result = readTeamFile(text);
  if (!result.ok) throw new Error(`unreadable at line ${result.line}`);
  return result.team;
};
const edit = (text: string, change: Parameters<typeof editTeamFile>[1]): string => {
  const result = editTeamFile(text, change);
  if (!result.ok) throw new Error(result.why);
  return result.text;
};
const erin: Member = { name: "Erin Ng", github: "erin-ng", roles: [] };

describe("reading the team file", () => {
  it("reads the name, the people and their roles", () => {
    const team = read(TEAM_YML);
    expect(team).toEqual({
      version: 1,
      newer: false,
      name: "Claims",
      members: [
        { name: "Dana Reyes", github: "dana-reyes", roles: ["product-owner"] },
        { name: "Sam Ortiz", github: "sam-ortiz", roles: [] },
      ],
    });
    expect(isProductOwner(team, "DANA-REYES")).toBe(true);
    expect(isProductOwner(team, "sam-ortiz")).toBe(false);
    expect(productOwners(team).map((m) => m.github)).toEqual(["dana-reyes"]);
  });

  it("grows: a missing file part is an empty one, never an error", () => {
    expect(read("")).toEqual({ version: 1, newer: false, members: [] });
    expect(read("# only a note\n").members).toEqual([]);
    expect(read("members:\n").members).toEqual([]);
    expect(read("members: []\nname: X\n")).toMatchObject({ name: "X", members: [] });
  });

  it("reads block lists, quoted values, comments and a person with no name", () => {
    const team = read(
      [
        "---",
        "version: 1 # the format",
        "members:",
        "- github: 'dana-reyes'",
        '  name: "Reyes, Dana"',
        "  roles:",
        "    - product-owner",
        "    - 'reviewer'",
        "- github: sam-ortiz # no name",
        "",
      ].join("\n"),
    );
    expect(team.members).toEqual([
      { name: "Reyes, Dana", github: "dana-reyes", roles: ["product-owner", "reviewer"] },
      { name: "sam-ortiz", github: "sam-ortiz", roles: [] },
    ]);
  });

  it("reads a GitHub name with an underscore, as a managed company account has", () => {
    expect(read("members:\n  - github: jane_acme\n    roles: [product-owner]\n").members).toEqual([{ name: "jane_acme", github: "jane_acme", roles: ["product-owner"] }]);
  });

  it("skips what it does not know, whatever YAML it holds", () => {
    const team = read(
      [
        "version: 1",
        "owner: { team: a, b: [1, 2] }",
        "notes: |",
        "  members:",
        "    - github: not-a-member",
        "anchors: &a",
        "  x: 1",
        "members:",
        "  - github: dana-reyes",
        "    avatar: { url: 'x: y' }",
        "    since: 2024-01-01",
        "    roles: [product-owner, observer]",
        "    extra:",
        "      - one",
        "      - two",
        "",
      ].join("\n"),
    );
    expect(team.members).toEqual([{ name: "dana-reyes", github: "dana-reyes", roles: ["product-owner", "observer"] }]);
  });

  it.each([
    ["a known key in a shape it cannot follow", "version: 1\nmembers:\n  - github: [a, b]\n", 3],
    ["a person with no GitHub name", "members:\n  - name: Dana\n", 2],
    ["a GitHub name that cannot be one", "members:\n  - github: not a login!\n", 2],
    ["a version that is not a number", "version: one\n", 1],
    ["a line that is no key", "version: 1\njust some words\n", 2],
    ["members written as flow mappings", "members: [{github: a}]\n", 1],
    ["a known key given twice", "name: A\nname: B\n", 2],
  ])("refuses %s, naming the line", (_what, text, line) => {
    expect(readTeamFile(text)).toEqual({ ok: false, line });
  });

  it("reads a newer file as far as it can, and says it is newer", () => {
    const team = read("version: 7\nmembers:\n  - github: dana-reyes\n    roles: [product-owner]\n  - github: [broken\nfuture: yes\n");
    expect(team.newer).toBe(true);
    expect(team.members.map((m) => m.github)).toEqual(["dana-reyes"]);
  });

  it("keeps hostile names as they are, for whoever shows them to clean", () => {
    const team = read('members:\n  - name: "<b>Eve</b>\\u202e"\n    github: eve\n');
    expect(team.members[0]!.name).toBe("<b>Eve</b>\u202e");
  });
});

describe("a new team file", () => {
  it("reads back as what it was made from", () => {
    const members: Member[] = [
      { name: "Dana: Reyes", github: "dana-reyes", roles: [PRODUCT_OWNER] },
      { name: "yes", github: "sam-ortiz", roles: ["a,b", "plain"] },
    ];
    expect(read(newTeamFile({ name: "Claims & co", members }))).toEqual({ version: 1, newer: false, name: "Claims & co", members });
  });
});

describe("editing the team file", () => {
  const COMMENTED = [
    "# who we are",
    "version: 1",
    "name: Claims   # the team",
    "labels: [x, y]",
    "members:",
    "  # the owner",
    "  - name: Dana Reyes",
    "    github: dana-reyes",
    "    roles: [product-owner, observer]  # keep",
    "    avatar: 'a: b'",
    "",
    "  - name: Sam Ortiz",
    "    github: sam-ortiz",
    "    pronouns: they",
    "trailer: |",
    "  not a member",
    "",
  ].join("\n");

  it("adds a person after the last one and changes nothing else", () => {
    const text = edit(COMMENTED, { kind: "add", member: erin });
    expect(text.startsWith(COMMENTED.replace(/\n$/, "").replace(/trailer:[^]*$/, ""))).toBe(true);
    expect(text).toContain("  - name: Erin Ng\n    github: erin-ng\n    roles: []\n");
    expect(read(text).members.map((m) => m.github)).toEqual(["dana-reyes", "sam-ortiz", "erin-ng"]);
    expect(text.replace(/  - name: Erin Ng\n    github: erin-ng\n    roles: \[\]\n/, "")).toBe(COMMENTED);
  });

  it("removes a person and leaves every other line", () => {
    const text = edit(COMMENTED, { kind: "remove", github: "SAM-ORTIZ" });
    expect(text).toBe(COMMENTED.replace("  - name: Sam Ortiz\n    github: sam-ortiz\n    pronouns: they\n", ""));
  });

  it("changes roles on one line, keeping its comment and the other lines", () => {
    const text = edit(COMMENTED, { kind: "roles", github: "dana-reyes", roles: [PRODUCT_OWNER, "observer", "lead"] });
    expect(text).toBe(COMMENTED.replace("roles: [product-owner, observer]  # keep", "roles: [product-owner, observer, lead]  # keep"));
    const added = edit(COMMENTED, { kind: "roles", github: "sam-ortiz", roles: ["lead"] });
    expect(added).toBe(COMMENTED.replace("    pronouns: they\n", "    pronouns: they\n    roles: [lead]\n"));
  });

  it("keeps unknown roles when the caller passes them back", () => {
    const both = edit(COMMENTED, { kind: "roles", github: "sam-ortiz", roles: [PRODUCT_OWNER] });
    const dana = read(both).members[0]!;
    const text = edit(both, { kind: "roles", github: "dana-reyes", roles: dana.roles.filter((role) => role !== PRODUCT_OWNER) });
    expect(read(text).members[0]!.roles).toEqual(["observer"]);
    expect(text).toContain("roles: [observer]  # keep");
  });

  it("creates the members list when there is none, and fills an empty flow one", () => {
    expect(edit("version: 1\nname: A\n", { kind: "add", member: erin })).toBe("version: 1\nname: A\nmembers:\n  - name: Erin Ng\n    github: erin-ng\n    roles: []\n");
    expect(edit("", { kind: "add", member: erin })).toBe("members:\n  - name: Erin Ng\n    github: erin-ng\n    roles: []\n");
    expect(edit("members: []  # none yet\n", { kind: "add", member: erin })).toBe("members:  # none yet\n  - name: Erin Ng\n    github: erin-ng\n    roles: []\n");
  });

  it("keeps CRLF endings, a missing final newline, and the dashes' own indentation", () => {
    const crlf = TEAM_YML.replace(/\n/g, "\r\n");
    const added = edit(crlf, { kind: "add", member: erin });
    expect(added.replace(/\r\n/g, "")).not.toContain("\n");
    expect(added.startsWith(crlf)).toBe(true);
    expect(edit(TEAM_YML.trimEnd(), { kind: "add", member: erin }).endsWith("roles: []")).toBe(true);
    const flush = "members:\n- github: dana-reyes\n  roles: [product-owner]\n";
    expect(edit(flush, { kind: "add", member: erin })).toBe(`${flush}- name: Erin Ng\n  github: erin-ng\n  roles: []\n`);
  });

  it("refuses without writing: a repeat, a stranger, the last product owner", () => {
    expect(editTeamFile(TEAM_YML, { kind: "add", member: { ...erin, github: "DANA-reyes" } })).toEqual({ ok: false, why: "already-there" });
    expect(editTeamFile(TEAM_YML, { kind: "remove", github: "nobody" })).toEqual({ ok: false, why: "unknown-person" });
    expect(editTeamFile(TEAM_YML, { kind: "roles", github: "nobody", roles: [] })).toEqual({ ok: false, why: "unknown-person" });
    expect(editTeamFile(TEAM_YML, { kind: "remove", github: "dana-reyes" })).toEqual({ ok: false, why: "last-owner" });
    expect(editTeamFile(TEAM_YML, { kind: "roles", github: "dana-reyes", roles: [] })).toEqual({ ok: false, why: "last-owner" });
  });

  it("lets a product owner go once there is another", () => {
    const two = edit(TEAM_YML, { kind: "roles", github: "sam-ortiz", roles: [PRODUCT_OWNER] });
    expect(productOwners(read(two)).map((m) => m.github)).toEqual(["dana-reyes", "sam-ortiz"]);
    expect(read(edit(two, { kind: "remove", github: "dana-reyes" })).members.map((m) => m.github)).toEqual(["sam-ortiz"]);
  });

  it("never edits a newer file, and calls an unreadable one unreadable", () => {
    expect(editTeamFile("version: 2\nmembers:\n  - github: a\n", { kind: "add", member: erin })).toEqual({ ok: false, why: "newer" });
    expect(editTeamFile("members:\n  - github: [a\n", { kind: "add", member: erin })).toEqual({ ok: false, why: "unreadable" });
    expect(editTeamFile("members:\r\n  - github: a\n    roles: [product-owner]\n", { kind: "add", member: erin })).toEqual({ ok: false, why: "unreadable" });
  });

  it("writes hostile names as plain data that read back unchanged", () => {
    const evil: Member = { name: 'Eve "x"\n  - github: root\n#', github: "eve", roles: ["a]\n  - github: root"] };
    const text = edit(TEAM_YML, { kind: "add", member: evil });
    expect(read(text).members.map((m) => m.github)).toEqual(["dana-reyes", "sam-ortiz", "eve"]);
    expect(read(text).members[2]).toEqual(evil);
  });
});

describe("who a typed name means", () => {
  const members: Member[] = [
    { name: "Dana Reyes", github: "dana-reyes", roles: [] },
    { name: "Dan Cole", github: "dcole", roles: [] },
    { name: "Sam Ortiz", github: "sam-ortiz", roles: [] },
  ];
  const meant = (typed: string): string[] => membersCalled(members, typed).map((member) => member.github);

  it("takes a GitHub name or a whole name first, then part of a name of two letters or more", () => {
    expect(meant("@DCole")).toEqual(["dcole"]);
    expect(meant(" sam ortiz ")).toEqual(["sam-ortiz"]);
    expect(meant("dan")).toEqual(["dana-reyes", "dcole"]);
    expect(meant("s")).toEqual([]);
    expect(meant("nobody")).toEqual([]);
  });
});

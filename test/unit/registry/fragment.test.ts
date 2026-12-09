import { describe, expect, it } from "vitest";
import type { RepoFields } from "../../../src/registry/checks.js";
import {
  addListItem,
  addRepoEntry,
  newDomainFile,
  readOutline,
  removeListItem,
  removeRepoEntry,
  setGroupDescription,
  setRepoFields,
  yamlScalar,
} from "../../../src/registry/fragment.js";

const PATH = "registry/metalhexx/rad-orc.yml";
const lines = (...rows: string[]): string => rows.join("\n") + "\n";
const crlf = (text: string): string => text.replace(/\n/g, "\r\n");

const WIDGET: RepoFields = {
  name: "widget",
  github: "Me/widget",
  remote: "https://github.com/Me/widget",
  defaultBranch: "main",
  description: "A widget — for tests",
};
const widgetBlock = (indent: string, fields: string): string[] => [
  `${indent}widget:`,
  `${fields}remote: https://github.com/Me/widget`,
  `${fields}github: Me/widget`,
  `${fields}default_branch: main`,
  `${fields}description: A widget — for tests`,
];

/** The shape of registry/metalhexx/rad-orc.yml. */
const REAL = lines(
  "repos:",
  "  rad-orc-source:",
  "    remote: https://github.com/MetalHexx/RadOrchestration",
  "    github: MetalHexx/RadOrchestration",
  "    default_branch: main",
  "    description: The public Rad Orc fork — CLI, dashboard UI; look here for how Rad Orc is built",
  "",
  "  rad-agent:",
  "    remote: https://github.com/MetalHexx/rad-agent",
  "    github: MetalHexx/rad-agent",
  "    default_branch: main",
  "    description: Rad Agent, the successor to Rad Orc — a self-contained distribution",
  "",
  "repo_groups:",
  "  rad-orc:",
  "    kind: domain",
  "    description: Rad Orc itself — the source monorepo",
  "    members:",
  "      - rad-orc-source",
  "      - rad-agent",
);

const FLOW = REAL.replace("    members:\n      - rad-orc-source\n      - rad-agent\n", "    members: [rad-orc-source, rad-agent]\n");

const WIDE = lines(
  "repos:",
  "    rad-orc-source:",
  "        remote: https://github.com/MetalHexx/RadOrchestration",
  "        github: MetalHexx/RadOrchestration",
  "        default_branch: main",
  "        description: The public Rad Orc fork",
  "",
  "    rad-agent:",
  "        remote: https://github.com/MetalHexx/rad-agent",
  "        github: MetalHexx/rad-agent",
  "        default_branch: main",
  "        description: Rad Agent",
  "",
  "repo_groups:",
  "    rad-orc:",
  "        kind: domain",
  "        description: Rad Orc itself",
  "        members:",
  "            - rad-orc-source",
  "            - rad-agent",
);

const COMMENTED = lines(
  "# Rad Orc's own repos",
  "repos:",
  "  # the monorepo",
  "  rad-orc-source:  # canonical",
  "    remote: https://github.com/MetalHexx/RadOrchestration",
  "    github: MetalHexx/RadOrchestration",
  "    default_branch: main",
  "    description: The monorepo",
  "",
  "  # the agent",
  "  rad-agent:",
  "    remote: https://github.com/MetalHexx/rad-agent",
  "    github: MetalHexx/rad-agent",
  "    default_branch: main",
  "    description: Rad Agent",
  "  # more repos to come",
  "",
  "# ---- groups ----",
  "repo_groups:",
  "  rad-orc:",
  "    kind: domain",
  "    description: Rad Orc itself",
  "    members:",
  "      - rad-orc-source",
  "      # the agent",
  "      - rad-agent",
);

/** Descriptions written as `>-` blocks, with a blank line inside one. */
const FOLDED = lines(
  "repos:",
  "  rad-orc-source:",
  "    remote: https://github.com/MetalHexx/RadOrchestration",
  "    github: MetalHexx/RadOrchestration",
  "    default_branch: main",
  "    description: >-",
  "      The public Rad Orc fork,",
  "      its canonical source.",
  "",
  "      Look here for how it is built.",
  "",
  "  rad-agent:",
  "    remote: https://github.com/MetalHexx/rad-agent",
  "    github: MetalHexx/rad-agent",
  "    default_branch: main",
  "    description: >-",
  "      Rad Agent, the successor",
  "",
  "repo_groups:",
  "  rad-orc:",
  "    kind: domain",
  "    description: >-",
  "      Rad Orc itself,",
  "      the source monorepo",
  "    members: [rad-orc-source, rad-agent]",
);

const apply = (result: { ok: true; text: string } | { ok: false; problem: string }): string => {
  if (!result.ok) throw new Error(result.problem);
  return result.text;
};

describe("readOutline", () => {
  it("reads repos, groups and both list styles, whatever the indent or line endings", () => {
    const expected = {
      repos: ["rad-orc-source", "rad-agent"],
      groups: [{ name: "rad-orc", kind: "domain", members: ["rad-orc-source", "rad-agent"], uses: [] }],
    };
    for (const text of [REAL, FLOW, WIDE, crlf(REAL), COMMENTED, FOLDED]) {
      expect(readOutline(PATH, text)).toEqual({ ok: true, outline: expected });
    }
  });

  it("reads quoted keys and items, an empty `{}` section, block-list items at the field's indent, and `uses`", () => {
    const text = lines(
      "# header",
      "repos: {}",
      "repo_groups:",
      '  "storefront":  # the shop',
      "    kind: 'deployable'",
      "    uses:",
      "    - widget",
      '    - "gadget"',
      "    members: ['a', \"b, c\", d]",
      "  plain:",
      "    description: no kind",
      "parents:",
      "  plain: storefront",
    );
    expect(readOutline(PATH, text)).toEqual({
      ok: true,
      outline: {
        repos: [],
        groups: [
          { name: "storefront", kind: "deployable", members: ["a", "b, c", "d"], uses: ["widget", "gadget"] },
          { name: "plain", members: [], uses: [] },
        ],
      },
    });
  });

  it("reads an empty file", () => {
    expect(readOutline(PATH, "")).toEqual({ ok: true, outline: { repos: [], groups: [] } });
  });

  const refused: Array<[string, string, number]> = [
    ["a tab in the indentation", "repos:\n\tw:\n", 2],
    ["an anchor", "repos:\n  w: &anchor\n    remote: x\n", 2],
    ["an alias", "repos:\n  w:\n    remote: *anchor\n", 3],
    ["a tag", "repos:\n  w:\n    remote: !!str x\n", 3],
    ["a complex key", "repos:\n  ? w\n  : x\n", 2],
    ["a flow mapping for an entry", "repos:\n  w: {remote: x}\n", 2],
    ["a multi-line flow list", "repo_groups:\n  d:\n    members: [a,\n      b]\n", 3],
    ["a nested flow list", "repo_groups:\n  d:\n    members: [[a]]\n", 3],
    ["a scalar for a list", "repo_groups:\n  d:\n    members: a\n", 3],
    ["a mapping item in a block list", "repo_groups:\n  d:\n    members:\n      - a: b\n", 4],
    ["a duplicate entry", "repos:\n  w:\n    remote: x\n  w:\n    remote: y\n", 4],
    ["a duplicate field", "repos:\n  w:\n    remote: x\n    remote: y\n", 4],
    ["a duplicate section", "repos: {}\nrepos: {}\n", 2],
    ["a document marker", "---\nrepos: {}\n", 1],
    ["a document end marker", "repos: {}\n...\n", 2],
    ["an unexpected top-level key", "repos: {}\nextras: {}\n", 2],
    ["a flow section that isn't empty", "repos: {a: b}\n", 1],
    ["entries under a flow `{}`", "repos: {}\n  w:\n    remote: x\n", 2],
    ["inconsistent entry indents", "repos:\n  a:\n    remote: x\n   b:\n", 4],
    ["inconsistent field indents", "repos:\n  a:\n    remote: x\n  b:\n      remote: y\n", 5],
    ["mixed line endings", "repos:\r\n  a:\n    remote: x\n", 2],
  ];
  it.each(refused)("refuses %s, naming the file and line", (_, text, line) => {
    expect(readOutline(PATH, text)).toEqual({
      ok: false,
      problem: `${PATH} line ${line} uses YAML this editor doesn't handle; make this change by hand`,
    });
  });

  it("refuses from every primitive, writing nothing", () => {
    const bad = "repos:\n  w: &a\n    remote: x\n";
    for (const result of [
      addRepoEntry(PATH, bad, WIDGET),
      setRepoFields(PATH, bad, "w", { remote: "y" }),
      removeRepoEntry(PATH, bad, "w"),
      addListItem(PATH, bad, "d", "members", "x"),
      removeListItem(PATH, bad, "d", "uses", "x"),
      setGroupDescription(PATH, bad, "d", "x"),
    ]) {
      expect(result).toEqual({ ok: false, problem: `${PATH} line 2 uses YAML this editor doesn't handle; make this change by hand` });
    }
  });
});

describe("addRepoEntry", () => {
  it("appends the entry last in repos, before the blank line that precedes repo_groups", () => {
    const expected = REAL.replace("\nrepo_groups:", ["", ...widgetBlock("  ", "    ")].join("\n") + "\n\nrepo_groups:");
    expect(apply(addRepoEntry(PATH, REAL, WIDGET))).toBe(expected);
    expect(apply(addRepoEntry(PATH, REAL, WIDGET))).toContain(
      "default_branch: main\n    description: Rad Agent, the successor to Rad Orc — a self-contained distribution\n\n  widget:\n    remote:",
    );
  });

  it("uses the file's indents and line endings, and leaves flow lists alone", () => {
    expect(apply(addRepoEntry(PATH, FLOW, WIDGET))).toBe(
      FLOW.replace("\nrepo_groups:", ["", ...widgetBlock("  ", "    ")].join("\n") + "\n\nrepo_groups:"),
    );
    expect(apply(addRepoEntry(PATH, WIDE, WIDGET))).toBe(
      WIDE.replace("\nrepo_groups:", ["", ...widgetBlock("    ", "        ")].join("\n") + "\n\nrepo_groups:"),
    );
    expect(apply(addRepoEntry(PATH, crlf(REAL), WIDGET))).toBe(
      crlf(REAL.replace("\nrepo_groups:", ["", ...widgetBlock("  ", "    ")].join("\n") + "\n\nrepo_groups:")),
    );
  });

  it("goes before the comments that trail the last entry, keeping every comment where it was", () => {
    expect(apply(addRepoEntry(PATH, COMMENTED, WIDGET))).toBe(
      COMMENTED.replace(
        "    description: Rad Agent\n  # more repos to come\n",
        ["    description: Rad Agent", "", ...widgetBlock("  ", "    "), "  # more repos to come", ""].join("\n"),
      ),
    );
  });

  it("follows a file whose entries have no blank line between them", () => {
    const tight = lines("repos:", "  a:", "    remote: x", "  b:", "    remote: y", "repo_groups: {}");
    expect(apply(addRepoEntry(PATH, tight, WIDGET))).toBe(
      lines("repos:", "  a:", "    remote: x", "  b:", "    remote: y", ...widgetBlock("  ", "    "), "repo_groups: {}"),
    );
  });

  it("turns `repos: {}` into a block, using the indents of the rest of the file", () => {
    const empty = lines("repos: {}  # none yet", "", "repo_groups:", "    d:", "        kind: domain");
    expect(apply(addRepoEntry(PATH, empty, WIDGET))).toBe(
      lines("repos:  # none yet", ...widgetBlock("    ", "        "), "", "repo_groups:", "    d:", "        kind: domain"),
    );
  });

  it("creates `repos:` before repo_groups, before the comment that heads it, and below a file header", () => {
    const groupsOnly = lines("# header", "", "# the domains", "repo_groups:", "  d:", "    kind: domain");
    expect(apply(addRepoEntry(PATH, groupsOnly, WIDGET))).toBe(
      lines("# header", "", "repos:", ...widgetBlock("  ", "    "), "", "# the domains", "repo_groups:", "  d:", "    kind: domain"),
    );
    const headed = lines("# header", "repo_groups:", "  d:", "    kind: domain");
    expect(apply(addRepoEntry(PATH, headed, WIDGET))).toBe(
      lines("# header", "", "repos:", ...widgetBlock("  ", "    "), "", "repo_groups:", "  d:", "    kind: domain"),
    );
  });

  it("appends after a `>-` description whose block ends the last entry", () => {
    expect(apply(addRepoEntry(PATH, FOLDED, WIDGET))).toBe(
      FOLDED.replace("\nrepo_groups:", ["", ...widgetBlock("  ", "    ")].join("\n") + "\n\nrepo_groups:"),
    );
  });

  it("quotes values that need it and refuses a name the file already has", () => {
    const tricky = apply(addRepoEntry(PATH, REAL, { ...WIDGET, description: "Note: yes # really" }));
    expect(tricky).toContain('    description: "Note: yes # really"\n\nrepo_groups:');
    expect(addRepoEntry(PATH, REAL, { ...WIDGET, name: "rad-agent" })).toEqual({
      ok: false,
      problem: `${PATH} already has a repo named rad-agent`,
    });
  });

  it("keeps a missing trailing newline missing", () => {
    const text = lines("repos:", "  a:", "    remote: x").slice(0, -1);
    expect(apply(addRepoEntry(PATH, text, WIDGET))).toBe(lines("repos:", "  a:", "    remote: x", "", ...widgetBlock("  ", "    ")).slice(0, -1));
  });
});

describe("setRepoFields", () => {
  it("replaces a field with one line and touches nothing else", () => {
    expect(apply(setRepoFields(PATH, REAL, "rad-agent", { description: "Rad Agent, renamed" }))).toBe(
      REAL.replace("Rad Agent, the successor to Rad Orc — a self-contained distribution", "Rad Agent, renamed"),
    );
    expect(apply(setRepoFields(PATH, REAL, "rad-agent", { remote: "https://github.com/Me/other", github: "Me/other", defaultBranch: "trunk" }))).toBe(
      REAL.replace("remote: https://github.com/MetalHexx/rad-agent", "remote: https://github.com/Me/other")
        .replace("github: MetalHexx/rad-agent", "github: Me/other")
        .replace("    default_branch: main\n    description: Rad Agent, the", "    default_branch: trunk\n    description: Rad Agent, the"),
    );
  });

  it("replaces a `>-` block's whole extent, blank lines inside it included, and keeps the separators", () => {
    expect(apply(setRepoFields(PATH, FOLDED, "rad-orc-source", { description: "One line now" }))).toBe(
      FOLDED.replace(
        "    description: >-\n      The public Rad Orc fork,\n      its canonical source.\n\n      Look here for how it is built.\n",
        "    description: One line now\n",
      ),
    );
  });

  it("writes in the file's own indent and line endings", () => {
    expect(apply(setRepoFields(PATH, WIDE, "rad-agent", { description: "New" }))).toBe(WIDE.replace("        description: Rad Agent\n", "        description: New\n"));
    expect(apply(setRepoFields(PATH, crlf(REAL), "rad-agent", { defaultBranch: "dev" }))).toBe(
      crlf(REAL.replace("    default_branch: main\n    description: Rad Agent,", "    default_branch: dev\n    description: Rad Agent,")),
    );
  });

  it("adds an absent field at the end of the entry, before the separator", () => {
    const text = lines("repos:", "  a:", "    remote: x", "", "  b:", "    remote: y");
    expect(apply(setRepoFields(PATH, text, "a", { description: "Hi: there" }))).toBe(
      lines("repos:", "  a:", "    remote: x", '    description: "Hi: there"', "", "  b:", "    remote: y"),
    );
  });

  it("does not take a trailing comment or the next entry into the extent", () => {
    const edited = apply(setRepoFields(PATH, COMMENTED, "rad-orc-source", { description: "Monorepo" }));
    expect(edited).toBe(COMMENTED.replace("description: The monorepo", "description: Monorepo"));
    const trailing = lines("repos:", "  a:", "    description: old", "      # stray", "    remote: x");
    expect(apply(setRepoFields(PATH, trailing, "a", { description: "new" }))).toBe(lines("repos:", "  a:", "    description: new", "      # stray", "    remote: x"));
  });

  it("replaces a multi-line quoted value", () => {
    const text = lines("repos:", "  a:", '    description: "first', "      second", '      third"', "    remote: x");
    expect(apply(setRepoFields(PATH, text, "a", { description: "one" }))).toBe(lines("repos:", "  a:", "    description: one", "    remote: x"));
  });

  it("refuses a repo that isn't there, even with nothing to set", () => {
    const problem = { ok: false, problem: `${PATH} has no repo named nope` };
    expect(setRepoFields(PATH, REAL, "nope", { description: "x" })).toEqual(problem);
    expect(setRepoFields(PATH, REAL, "nope", {})).toEqual(problem);
    expect(setRepoFields(PATH, REAL, "rad-agent", {})).toEqual({ ok: true, text: REAL });
  });
});

describe("removeRepoEntry", () => {
  const three = lines(
    "repos:",
    "  a:",
    "    remote: x",
    "",
    "  b:",
    "    remote: y",
    "    description: >-",
    "      folded",
    "",
    "  c:",
    "    remote: z",
    "",
    "repo_groups: {}",
  );

  it("deletes the entry and leaves a single blank line between its neighbours", () => {
    expect(apply(removeRepoEntry(PATH, three, "b"))).toBe(
      lines("repos:", "  a:", "    remote: x", "", "  c:", "    remote: z", "", "repo_groups: {}"),
    );
  });

  it("deletes an entry whose `>-` block has a blank line inside it, and no more", () => {
    expect(apply(removeRepoEntry(PATH, FOLDED, "rad-orc-source"))).toBe(
      FOLDED.replace(
        "  rad-orc-source:\n    remote: https://github.com/MetalHexx/RadOrchestration\n    github: MetalHexx/RadOrchestration\n    default_branch: main\n    description: >-\n      The public Rad Orc fork,\n      its canonical source.\n\n      Look here for how it is built.\n\n",
        "",
      ),
    );
  });

  it("handles the last entry and the first", () => {
    expect(apply(removeRepoEntry(PATH, three, "c"))).toBe(
      lines("repos:", "  a:", "    remote: x", "", "  b:", "    remote: y", "    description: >-", "      folded", "", "repo_groups: {}"),
    );
    expect(apply(removeRepoEntry(PATH, three, "a"))).toBe(
      lines("repos:", "  b:", "    remote: y", "    description: >-", "      folded", "", "  c:", "    remote: z", "", "repo_groups: {}"),
    );
  });

  it("writes `repos: {}` when the last entry goes, keeping the blank line and a comment", () => {
    const one = lines("repos:  # all of them", "  a:", "    remote: x", "", "repo_groups: {}");
    expect(apply(removeRepoEntry(PATH, one, "a"))).toBe(lines("repos: {}  # all of them", "", "repo_groups: {}"));
  });

  it("leaves the comments around the entry where they were, and keeps CRLF endings", () => {
    expect(apply(removeRepoEntry(PATH, COMMENTED, "rad-agent"))).toBe(
      COMMENTED.replace(
        "  # the agent\n  rad-agent:\n    remote: https://github.com/MetalHexx/rad-agent\n    github: MetalHexx/rad-agent\n    default_branch: main\n    description: Rad Agent\n",
        "  # the agent\n",
      ),
    );
    expect(apply(removeRepoEntry(PATH, crlf(three), "b"))).toBe(
      crlf(lines("repos:", "  a:", "    remote: x", "", "  c:", "    remote: z", "", "repo_groups: {}")),
    );
  });

  it("refuses a repo that isn't there", () => {
    expect(removeRepoEntry(PATH, REAL, "nope")).toEqual({ ok: false, problem: `${PATH} has no repo named nope` });
  });
});

describe("addListItem", () => {
  it("appends to a block list at the list's own item indent", () => {
    expect(apply(addListItem(PATH, REAL, "rad-orc", "members", "widget"))).toBe(REAL + "      - widget\n");
    expect(apply(addListItem(PATH, WIDE, "rad-orc", "members", "widget"))).toBe(WIDE + "            - widget\n");
    expect(apply(addListItem(PATH, crlf(REAL), "rad-orc", "members", "widget"))).toBe(crlf(REAL + "      - widget\n"));
    expect(apply(addListItem(PATH, COMMENTED, "rad-orc", "members", "widget"))).toBe(COMMENTED + "      - widget\n");
  });

  it("appends to a block list whose items sit at the field's indent", () => {
    const text = lines("repo_groups:", "  d:", "    members:", "    - a", "    # b is next", "    - b", "    description: x");
    expect(apply(addListItem(PATH, text, "d", "members", "c"))).toBe(
      lines("repo_groups:", "  d:", "    members:", "    - a", "    # b is next", "    - b", "    - c", "    description: x"),
    );
  });

  it("keeps a flow list a flow list, and quotes only what it must", () => {
    expect(apply(addListItem(PATH, FLOW, "rad-orc", "members", "widget"))).toBe(FLOW.replace("[rad-orc-source, rad-agent]", "[rad-orc-source, rad-agent, widget]"));
    const quoted = lines("repo_groups:", "  d:", "    members: ['a', b]  # who", "    kind: domain");
    expect(apply(addListItem(PATH, quoted, "d", "members", "x,y"))).toBe(lines("repo_groups:", "  d:", '    members: [\'a\', b, "x,y"]  # who', "    kind: domain"));
  });

  it("converts `members: []` to a block list two columns in", () => {
    const empty = lines("repo_groups:", "  d:", "    kind: domain", "    members: []  # none", "", "  e:", "    kind: domain");
    expect(apply(addListItem(PATH, empty, "d", "members", "a"))).toBe(
      lines("repo_groups:", "  d:", "    kind: domain", "    members:  # none", "      - a", "", "  e:", "    kind: domain"),
    );
    const wide = lines("repo_groups:", "    d:", "        members: []");
    expect(apply(addListItem(PATH, wide, "d", "members", "a"))).toBe(lines("repo_groups:", "    d:", "        members:", "          - a"));
  });

  it("adds a missing members field at the end of the group", () => {
    const text = lines("repo_groups:", "  d:", "    kind: domain", "", "  e:", "    kind: domain");
    expect(apply(addListItem(PATH, text, "d", "members", "a"))).toBe(
      lines("repo_groups:", "  d:", "    kind: domain", "    members:", "      - a", "", "  e:", "    kind: domain"),
    );
  });

  it("leaves the text alone when the item is already listed", () => {
    expect(apply(addListItem(PATH, REAL, "rad-orc", "members", "rad-agent"))).toBe(REAL);
    expect(apply(addListItem(PATH, FLOW, "rad-orc", "members", "rad-agent"))).toBe(FLOW);
  });

  it("refuses a group that isn't there", () => {
    expect(addListItem(PATH, REAL, "nope", "members", "a")).toEqual({ ok: false, problem: `${PATH} has no group named nope` });
  });
});

describe("removeListItem", () => {
  it("removes the item line from a block list, leaving its comments", () => {
    expect(apply(removeListItem(PATH, REAL, "rad-orc", "members", "rad-orc-source"))).toBe(REAL.replace("      - rad-orc-source\n", ""));
    expect(apply(removeListItem(PATH, COMMENTED, "rad-orc", "members", "rad-agent"))).toBe(COMMENTED.replace("      - rad-agent\n", ""));
    expect(apply(removeListItem(PATH, crlf(REAL), "rad-orc", "members", "rad-agent"))).toBe(crlf(REAL.replace("      - rad-agent\n", "")));
  });

  it("writes `<field>: []` when the last item goes", () => {
    const one = lines("repo_groups:", "  d:", "    uses:", "      - a  # only", "    description: x");
    expect(apply(removeListItem(PATH, one, "d", "uses", "a"))).toBe(lines("repo_groups:", "  d:", "    uses: []", "    description: x"));
    expect(apply(removeListItem(PATH, FOLDED.replace("[rad-orc-source, rad-agent]", "[rad-agent]"), "rad-orc", "members", "rad-agent"))).toContain(
      "      the source monorepo\n    members: []\n",
    );
  });

  it("rebuilds a flow list without the item, keeping the other items as written", () => {
    expect(apply(removeListItem(PATH, FLOW, "rad-orc", "members", "rad-agent"))).toBe(FLOW.replace("[rad-orc-source, rad-agent]", "[rad-orc-source]"));
    const quoted = lines("repo_groups:", "  d:", "    uses: ['a', \"b\",c]  # note");
    expect(apply(removeListItem(PATH, quoted, "d", "uses", "b"))).toBe(lines("repo_groups:", "  d:", "    uses: ['a', c]  # note"));
  });

  it("leaves the text alone when the item or the field is absent", () => {
    expect(apply(removeListItem(PATH, REAL, "rad-orc", "members", "nope"))).toBe(REAL);
    expect(apply(removeListItem(PATH, REAL, "rad-orc", "uses", "rad-agent"))).toBe(REAL);
  });

  it("refuses a group that isn't there", () => {
    expect(removeListItem(PATH, REAL, "nope", "uses", "a")).toEqual({ ok: false, problem: `${PATH} has no group named nope` });
  });
});

describe("setGroupDescription", () => {
  it("replaces a plain or `>-` description and adds a missing one", () => {
    expect(apply(setGroupDescription(PATH, REAL, "rad-orc", "Renamed"))).toBe(REAL.replace("description: Rad Orc itself — the source monorepo", "description: Renamed"));
    expect(apply(setGroupDescription(PATH, FOLDED, "rad-orc", "Renamed"))).toBe(
      FOLDED.replace("    description: >-\n      Rad Orc itself,\n      the source monorepo\n", "    description: Renamed\n"),
    );
    const bare = lines("repo_groups:", "  d:", "    kind: domain", "    members: []");
    expect(apply(setGroupDescription(PATH, bare, "d", "Hello"))).toBe(lines("repo_groups:", "  d:", "    kind: domain", "    members: []", "    description: Hello"));
  });
});

describe("newDomainFile", () => {
  const draft = { name: "payments", umbrella: "acme", description: "Payments — cards and refunds" };

  it("writes the repos, a blank line, then the domain listing them, at 2/4/6", () => {
    expect(newDomainFile({ ...draft, ownerTeam: "acme/payments" }, [WIDGET, { ...WIDGET, name: "gadget", github: "Me/gadget", remote: "https://github.com/Me/gadget" }])).toBe(
      lines(
        "repos:",
        ...widgetBlock("  ", "    "),
        "",
        "  gadget:",
        "    remote: https://github.com/Me/gadget",
        "    github: Me/gadget",
        "    default_branch: main",
        "    description: A widget — for tests",
        "",
        "repo_groups:",
        "  payments:",
        "    kind: domain",
        "    owner_team: acme/payments",
        "    description: Payments — cards and refunds",
        "    members:",
        "      - widget",
        "      - gadget",
      ),
    );
  });

  it("leaves repos out when there are none, and honours the line ending", () => {
    expect(newDomainFile(draft, [])).toBe(lines("repo_groups:", "  payments:", "    kind: domain", "    description: Payments — cards and refunds", "    members: []"));
    expect(newDomainFile(draft, [], "\r\n")).toBe(crlf(lines("repo_groups:", "  payments:", "    kind: domain", "    description: Payments — cards and refunds", "    members: []")));
  });

  it("is read back as written", () => {
    const text = newDomainFile(draft, [WIDGET]);
    expect(readOutline(PATH, text)).toEqual({
      ok: true,
      outline: { repos: ["widget"], groups: [{ name: "payments", kind: "domain", members: ["widget"], uses: [] }] },
    });
  });
});

describe("yamlScalar", () => {
  it("leaves ordinary text plain, non-ASCII dashes and punctuation included", () => {
    for (const plain of [
      "main",
      "MetalHexx/rad-agent",
      "https://github.com/MetalHexx/rad-agent",
      "git@github.com:MetalHexx/rad-agent",
      "The public Rad Orc fork and canonical source monorepo — CLI, dashboard UI, ...; look here",
      "A – B, C",
      "see v1.2 for 'details'",
      "a:b",
    ]) {
      expect(yamlScalar(plain)).toBe(plain);
    }
  });

  it("double-quotes what a plain scalar would misread", () => {
    for (const risky of ["a: b", "a #b", "- x", "-", "? x", ": x", "x:", "yes", "No", "TRUE", "null", "~", "n", "123", "1e3", "+5", ".5", "0x1F", ".inf", "", " lead", "trail ", "[x]", "{x}", "#c", "&a", "*a", "!t", "|", ">", "'q'", '"q"', "%x", "@x", "`x", "tab\there", "two\nlines", "bell\u0007", "\u2028x"]) {
      const scalar = yamlScalar(risky);
      expect(scalar.startsWith('"'), risky).toBe(true);
      expect(JSON.parse(scalar), risky).toBe(risky);
    }
  });

  it("escapes line separators and DEL rather than writing them raw", () => {
    expect(yamlScalar("a\u2028b\u007f")).toBe('"a\\u2028b\\u007f"');
  });
});

describe("extents and the seam", () => {
  it("changes only its own lines: every other byte of a commented, CRLF file is identical", () => {
    const text = crlf(COMMENTED);
    const edited = apply(setRepoFields(PATH, text, "rad-agent", { description: "Edited" }));
    expect(edited).toBe(text.replace("description: Rad Agent\r\n", "description: Edited\r\n"));
    const removed = apply(removeListItem(PATH, text, "rad-orc", "members", "rad-orc-source"));
    expect(removed).toBe(text.replace("      - rad-orc-source\r\n", ""));
  });

  it("does not mistake block-scalar text that looks like YAML for structure", () => {
    const text = lines("repos:", "  a:", "    description: |", "      remote: not-a-field", "      - not-a-list", "    remote: x", "", "  b:", "    remote: y");
    expect(readOutline(PATH, text)).toEqual({ ok: true, outline: { repos: ["a", "b"], groups: [] } });
    expect(apply(removeRepoEntry(PATH, text, "a"))).toBe(lines("repos:", "  b:", "    remote: y"));
  });
});

import { describe, expect, it } from "vitest";
import type { Change } from "../../../src/registry/change.js";
import type { Ownership } from "../../../src/registry/codeowners.js";
import type { RepoFields } from "../../../src/registry/checks.js";
import { pullBody, type Prepared } from "../../../src/registry/propose.js";
import { MAX_REASON } from "../../../src/registry/text.js";
import { HOSTILE } from "../../support/registry-fixtures.js";

const widget: RepoFields = {
  name: "widget",
  github: "Me/widget",
  remote: "https://github.com/Me/widget",
  defaultBranch: "main",
  description: "A widget that does one thing",
};

const OWNS: Ownership = { ownsAll: true, files: [], reviewers: [], unconfirmed: [] };
const NOT_OWNED: Ownership = { ownsAll: false, files: [], reviewers: ["@octocat", "@acme/payments"], unconfirmed: ["dev@example.com"] };

type Input = Pick<Prepared, "change" | "plan" | "files" | "ownership">;

function input(change: Change, o: { summary?: string[]; files?: string[]; ownership?: Ownership } = {}): Input {
  return {
    change,
    plan: { writes: [], summary: o.summary ?? ["Add repo widget to domain payments (registry/acme/payments.yml)"], title: "Add widget to payments", branchWords: "add-widget" },
    files: o.files ?? ["registry/acme/payments.yml", "site/index.html"],
    ownership: o.ownership ?? OWNS,
  };
}

const addWidget: Change = { kind: "add-repo", repo: { ...widget, domain: "payments" } };
const headings = (body: string): string[] => body.split("\n").filter((line) => line.startsWith("## "));

describe("pullBody", () => {
  it("has what changes, the entry, who reviews and what was checked, in that order, for an add", () => {
    const body = pullBody(input(addWidget));
    expect(headings(body)).toEqual(["## What changes", "## Entry", "## Review", "## Checked"]);
    expect(body).toContain("- `Add repo widget to domain payments (registry/acme/payments.yml)`");
    expect(body).toContain("- Repo: `widget`");
    expect(body).toContain("- Domain: `payments`");
    expect(body).toContain("- GitHub: `Me/widget`");
    expect(body).toContain("- Remote: `https://github.com/Me/widget`");
    expect(body).toContain("- Default branch: `main`");
    expect(body).toContain("- Description: `A widget that does one thing`");
    expect(body).toContain("- Files (2): `registry/acme/payments.yml`, `site/index.html`");
    expect(body).toContain("- The person opening this owns every file it touches.");
    expect(body).toContain("`npm run validate` passed");
    expect(body).toContain("`npm run site`");
  });

  it("is longer than the title and a file, and carries no agent attribution", () => {
    const body = pullBody(input(addWidget));
    expect(body.split("\n").length).toBeGreaterThan(12);
    expect(body).not.toMatch(/co-authored|\bgenerated (with|by)\b|claude|rad agent/i);
  });

  it("adds a Why section only when the person gave a reason", () => {
    expect(headings(pullBody(input(addWidget), "Needed by the payments team"))).toEqual(["## What changes", "## Entry", "## Why", "## Review", "## Checked"]);
    expect(pullBody(input(addWidget), "Needed by the payments team")).toContain("## Why\n\nNeeded by the payments team\n");
    for (const none of [undefined, "", "   ", "\n\t"]) expect(headings(pullBody(input(addWidget), none))).not.toContain("## Why");
  });

  it("keeps the person's own mentions, strips control characters and markup from their reason, and caps it", () => {
    const body = pullBody(input(addWidget), `Ask @octocat to look: <b>fast</b>\n\u0007\u202e${"x".repeat(900)}`);
    const why = body.split("## Why\n\n")[1]!.split("\n\n## Review")[0]!;
    expect(why).toContain("@octocat");
    expect(why).not.toMatch(/[<>\u0007\u202e\u200b\n]/);
    expect([...why].length).toBeLessThanOrEqual(MAX_REASON);
    expect(why.endsWith("...")).toBe(true);
  });

  it("puts every registry and entry value in a code span, so no mention or number links, and nothing hostile survives", () => {
    const hostile: RepoFields = { name: "widget", github: `Me/${HOSTILE}`, remote: `https://github.com/Me/x\n${HOSTILE}`, defaultBranch: HOSTILE, description: `@octocat fixes #1 ${HOSTILE} \`tick\`` };
    const body = pullBody(
      input({ kind: "add-repo", repo: { ...hostile, domain: HOSTILE } }, { summary: [`Add repo ${HOSTILE} @octocat #7`], files: [`registry/@octocat/${HOSTILE}.yml`], ownership: { ...NOT_OWNED, reviewers: [HOSTILE, "@octocat"] } }),
    );
    expect(body).not.toMatch(/[<>"\u0007\u202e\u200b]/);
    const outsideCode = body.replace(/`[^`\n]*`/g, "");
    expect(outsideCode).not.toContain("@octocat");
    expect(outsideCode).not.toContain("evil");
    expect(outsideCode).not.toMatch(/#\d/);
    expect(body).toContain("`tick`".replace(/`/g, "'"));
  });

  it("caps long values and the file list", () => {
    const files = Array.from({ length: 40 }, (_, index) => `registry/acme/file-${index}.yml`);
    const body = pullBody(input({ kind: "add-repo", repo: { ...widget, description: "d".repeat(900), domain: "payments" } }, { files }));
    expect(body).toContain("- Files (40):");
    expect(body).toContain("(+15 more)");
    expect(body).not.toContain("file-30.yml");
    const description = body.split("\n").find((line) => line.startsWith("- Description:"))!;
    expect([...description].length).toBeLessThan(540);
  });

  it("stays under GitHub's limit for a domain with hundreds of repos, and says how many it left out", () => {
    const repos = Array.from({ length: 200 }, (_v, i) => ({ ...widget, name: `repo-${i}`, github: `Acme/repo-${i}`, remote: `https://github.com/Acme/repo-${i}`, description: "d".repeat(500) }));
    const summary = repos.map((repo) => `Add repo ${repo.name} to domain labs (registry/acme/labs.yml)`);
    const body = pullBody(input({ kind: "add-domain", domain: { name: "labs", umbrella: "acme", description: "Experiments" }, repos }, { summary }), "x".repeat(900));
    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain("- And 185 more repos:");
    expect(body).toContain("- 160 more changes in the files below");
    expect(body).toContain("- Repo: `repo-14`");
    expect(body).not.toContain("- Repo: `repo-15`");
    expect(headings(body)).toEqual(["## What changes", "## Entry", "## Why", "## Review", "## Checked"]);
  });

  it("cuts a description that is still too long, saying so, rather than send one GitHub refuses", () => {
    const long = { ...widget, name: "w", description: "d".repeat(500) };
    const files = Array.from({ length: 25 }, (_v, i) => `registry/${"p".repeat(280)}-${i}.yml`);
    const summary = Array.from({ length: 40 }, () => "s".repeat(500));
    const body = pullBody(
      input(
        { kind: "add-domain", domain: { name: "labs", umbrella: "acme", description: "x" }, repos: Array.from({ length: 15 }, (_v, i) => ({ ...long, name: `${"n".repeat(190)}-${i}`, github: `A/${"g".repeat(130)}`, remote: `https://github.com/A/${"r".repeat(290)}` })) },
        { summary, files },
      ),
    );
    expect(body.length).toBeLessThan(65_536);
  });

  it("names the reviewers and what could not be confirmed when the person does not own every file", () => {
    const body = pullBody(input(addWidget, { ownership: NOT_OWNED }));
    expect(body).toContain("- Reviewers: `@octocat`, `@acme/payments`");
    expect(body).toContain("- Ownership could not be confirmed for: `dev@example.com`");
    expect(body).not.toContain("owns every file");
  });

  it.each<[string, Change, string[]]>([
    [
      "add-domain",
      { kind: "add-domain", domain: { name: "labs", umbrella: "acme", description: "Experiments", ownerTeam: "acme/labs" }, repos: [widget] },
      ["- Domain: `labs`", "- Umbrella: `acme`", "- Owner team: `acme/labs`", "- Description: `Experiments`", "- Repo: `widget`", "  - GitHub: `Me/widget`"],
    ],
    ["edit-repo", { kind: "edit-repo", name: "widget", fields: { defaultBranch: "trunk", description: "Better" } }, ["- Repo: `widget`", "- Default branch: `trunk`", "- Description: `Better`"]],
    ["move-repo", { kind: "move-repo", name: "widget", to: "storefront", repo: widget }, ["- Repo: `widget`", "- Moves to domain: `storefront`"]],
    ["remove-repo", { kind: "remove-repo", name: "widget" }, ["- Repo: `widget`"]],
    ["edit-domain", { kind: "edit-domain", name: "payments", description: "Money in and out" }, ["- Domain: `payments`", "- Description: `Money in and out`"]],
  ])("describes a %s", (_kind, change, lines) => {
    const body = pullBody(input(change));
    for (const line of lines) expect(body).toContain(line);
    expect(headings(body)).toEqual(["## What changes", "## Entry", "## Review", "## Checked"]);
  });

  it("shows only the fields an edit changes", () => {
    const body = pullBody(input({ kind: "edit-repo", name: "widget", fields: { defaultBranch: "trunk" } }));
    expect(body).toContain("- Default branch: `trunk`");
    expect(body).not.toContain("- GitHub:");
    expect(body).not.toContain("- Description:");
  });
});

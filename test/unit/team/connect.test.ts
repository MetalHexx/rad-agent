import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GITHUB_API } from "../../../src/github/client.js";
import { PRODUCT } from "../../../src/product.js";
import { connectTeam, type ConnectEnv, type ConnectOutcome, type Dialogs } from "../../../src/team/connect.js";
import { readSeen } from "../../../src/team/settings.js";
import { PRODUCT_OWNER, readTeamFile } from "../../../src/team/team-file.js";
import * as words from "../../../src/team/words.js";
import { createGitHubWorld, type GitHubWorld } from "../../support/github-world.js";
import { TEAM_YML } from "./harness.js";

interface Script {
  select?: Array<string | undefined>;
  input?: Array<string | undefined>;
  confirm?: boolean[];
}

/** A person's answers, in order, and a record of what they were asked and of how much GitHub had been written to at each yes. */
function person(world: GitHubWorld, script: Script) {
  const seen = { selects: [] as Array<{ title: string; options: string[] }>, inputs: [] as string[], confirms: [] as Array<{ title: string; message: string; writesBefore: number }>, notes: [] as Array<{ message: string; type?: string }> };
  const writes = (): number => world.requests.filter((r) => r.method !== "GET" && r.path !== "/graphql").length;
  const queue = { select: [...(script.select ?? [])], input: [...(script.input ?? [])], confirm: [...(script.confirm ?? [])] };
  const ui: Dialogs = {
    select: async (title, options) => {
      seen.selects.push({ title, options });
      return queue.select.shift();
    },
    input: async (title) => {
      seen.inputs.push(title);
      return queue.input.shift();
    },
    confirm: async (title, message) => {
      seen.confirms.push({ title, message, writesBefore: writes() });
      return queue.confirm.shift() ?? false;
    },
    notify: (message, type) => void seen.notes.push({ message, ...(type ? { type } : {}) }),
  };
  return { ui, seen, writes };
}

let tmp: string;
let dir: string;
let world: GitHubWorld;
let sleeps: number[];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "team-connect-"));
  dir = join(tmp, "team");
  world = createGitHubWorld();
  world.login = "casey";
  sleeps = [];
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const env = (over: Partial<ConnectEnv> = {}): ConnectEnv => ({
  env: { GH_TOKEN: "test-token" },
  apiBase: GITHUB_API,
  fetch: world.fetch,
  dir,
  productName: "Rad Agent",
  sleep: async (ms) => void sleeps.push(ms),
  ...over,
});
const run = (ui: Dialogs, over?: Partial<ConnectEnv>): Promise<ConnectOutcome> => connectTeam(ui, env(over));
const savedRepo = (): unknown => (existsSync(join(dir, "settings.json")) ? (JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as { repo?: string }).repo : undefined);
const teamOf = (text: string | undefined) => {
  const read = readTeamFile(text ?? "");
  if (!read.ok) throw new Error("unreadable");
  return read.team;
};
const SETUP_FILES = ["README.md", "team/instructions/README.md", "team/team.yml", "work/README.md"];

describe("the first question", () => {
  it("offers the three ways in, and does nothing on not now", async () => {
    const { ui, seen, writes } = person(world, { select: [words.OPTION_NOT_NOW] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.selects).toEqual([{ title: "Does your team already have a shared repo on GitHub?", options: ["Yes, I have the address", "No, create one for us", "Not now"] }]);
    expect([writes(), world.requests.length, savedRepo()]).toEqual([0, 0, undefined]);
  });

  it("does nothing when the dialog is dismissed", async () => {
    expect(await run(person(world, {}).ui)).toEqual({ kind: "not-now" });
  });
});

describe("connecting to a repo the team has", () => {
  const WRITER = { casey: "write" } as const;

  it("saves a repo that already has a team file, without writing to GitHub", async () => {
    world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: WRITER });
    const { ui, writes } = person(world, { select: [words.OPTION_HAVE], input: ["https://github.com/acme/TEAM.git"] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(savedRepo()).toBe("Acme/team");
    expect(readSeen(dir, "Acme/team")).toEqual({ repo: "Acme/team", login: "casey", productOwner: false, mainBranch: "main" });
    expect(existsSync(join(dir, "settings.schema.json"))).toBe(true);
    expect(writes()).toBe(0);
  });

  it.each([
    ["a team member", "sam-ortiz", TEAM_YML, "Connected to Acme/team. You are on the team as a team member."],
    ["a team member with a role of the team's own", "sam-ortiz", TEAM_YML.replace("roles: []", "roles: [qa]"), "Connected to Acme/team. You are on the team as a team member."],
    ["a product owner", "dana-reyes", TEAM_YML, "Connected to Acme/team. You are on the team as a product owner."],
    ["not on the team", "casey", TEAM_YML, "Connected to Acme/team. You aren't on the team yet. Choose Add me in /team."],
    ["not on a team this version can't change", "casey", TEAM_YML.replace("version: 1", "version: 2"), "Connected to Acme/team. You aren't on the team yet. This team file was written by a newer version, so it can't be changed from here. Update to change it."],
  ])("tells someone who joins where they stand and nothing about sharing the address: %s", async (_who, login, file, said) => {
    world.login = login;
    world.addRepo("Acme/team", { files: { "team/team.yml": file }, access: { [login]: "write" } });
    const { ui, seen } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(seen.notes).toEqual([{ message: said, type: "info" }]);
  });

  it("remembers that this person is a product owner", async () => {
    world.login = "dana-reyes";
    world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: { "dana-reyes": "write" } });
    await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"] }).ui);
    expect(readSeen(dir, "Acme/team")?.productOwner).toBe(true);
  });

  it("asks again once for an address that is not one, then gives up", async () => {
    const { ui, seen } = person(world, { select: [words.OPTION_HAVE], input: ["not an address", "still not"] });
    const outcome = await run(ui);
    expect(outcome.kind).toBe("failed");
    expect(seen.inputs).toHaveLength(2);
    expect(seen.notes.filter((n) => n.type === "warning")).toHaveLength(2);
    expect(world.requests).toEqual([]);

    world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: WRITER });
    const second = person(world, { select: [words.OPTION_HAVE], input: ["nope", "Acme/team"] });
    expect(await run(second.ui)).toEqual({ kind: "connected", repo: "Acme/team" });
  });

  it("will not use a repo the person cannot write to", async () => {
    world.addRepo("Acme/team", { files: { "team/team.yml": TEAM_YML }, access: { casey: "read" } });
    const outcome = await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"] }).ui);
    expect(outcome).toMatchObject({ kind: "failed", text: expect.stringContaining("write") });
    expect(savedRepo()).toBeUndefined();
  });

  it("calls a repo it cannot see not found, in fixed words", async () => {
    const outcome = await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/nowhere"] }).ui);
    expect(outcome).toEqual({ kind: "failed", text: "Couldn't look at the team's repo: not found, or no access to it." });
  });

  it("needs its own yes for a public repo", async () => {
    world.addRepo("Acme/team", { private: false, files: { "team/team.yml": TEAM_YML }, access: WRITER });
    const no = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"], confirm: [false] });
    expect(await run(no.ui)).toEqual({ kind: "not-now" });
    expect(savedRepo()).toBeUndefined();
    const yes = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"], confirm: [true] });
    expect(await run(yes.ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(yes.seen.confirms).toHaveLength(1);
  });

  it("never offers a setup over a team file it cannot read", async () => {
    world.addRepo("Acme/team", { files: { "team/team.yml": "version: x\n" }, access: WRITER });
    const { ui, seen, writes } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"], confirm: [true] });
    expect(await run(ui)).toMatchObject({ kind: "failed", text: expect.stringContaining("line 1") });
    expect([seen.confirms.length, writes(), savedRepo()]).toEqual([0, 0, undefined]);
  });

  it("says there is no sign-in", async () => {
    const outcome = await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team"] }).ui, { env: {}, run: async () => ({ code: 1, stdout: "", stderr: "" }) });
    expect(outcome).toMatchObject({ kind: "failed", text: "Couldn't look at the team's repo: you're not signed in to GitHub. Run \"gh auth login\" in a terminal, then try again." });
  });
});

describe("setting up a repo that has no team file", () => {
  const WRITER = { casey: "write", "dana-reyes": "write", "reader-ray": "read" } as const;

  it("makes one commit with the files and lists the person as product owner", async () => {
    const repo = world.addRepo("Acme/team", { files: { "README.md": "# ours\n" }, access: WRITER });
    const { ui, seen, writes } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(seen.confirms[0]!.writesBefore).toBe(0);
    expect(writes()).toBeGreaterThan(0);
    expect(repo.commitCount()).toBe(2);
    expect(Object.keys(repo.files()).sort()).toEqual(SETUP_FILES);
    expect(repo.file("README.md")).toBe("# ours\n");
    expect(teamOf(repo.file("team/team.yml")).members).toEqual([{ name: "casey", github: "casey", roles: [PRODUCT_OWNER] }]);
    expect(readSeen(dir, "Acme/team")).toMatchObject({ productOwner: true, mainBranch: "main" });
    expect(savedRepo()).toBe("Acme/team");
    // Whoever sets the team up is the one with an address to share.
    expect(seen.notes).toEqual([
      {
        message:
          "Your team uses Acme/team.\nShare this address with your teammates: https://github.com/Acme/team\nThey also need access to it on GitHub: https://github.com/Acme/team/settings/access",
        type: "info",
      },
    ]);
  });

  it("adds a README when the repo has none", async () => {
    const repo = world.addRepo("Acme/team", { files: { "src/x.txt": "x" }, access: WRITER });
    await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [true] }).ui);
    expect(Object.keys(repo.files()).sort()).toEqual([...SETUP_FILES, "src/x.txt"].sort());
  });

  it("leaves a README the repo already has untouched, in every starter folder", async () => {
    const repo = world.addRepo("Acme/team", {
      files: { "README.md": "OURS", "work/README.md": "OUR WORK NOTES", "team/instructions/README.md": "OUR INSTRUCTION NOTES" },
      access: WRITER,
    });
    expect(await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [true] }).ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(repo.file("README.md")).toBe("OURS");
    expect(repo.file("work/README.md")).toBe("OUR WORK NOTES");
    expect(repo.file("team/instructions/README.md")).toBe("OUR INSTRUCTION NOTES");
    expect(repo.file("team/team.yml")).toBeDefined();
  });

  it("lists a named product owner who can write, and the person setting up beside them", async () => {
    world.addUser("dana-reyes");
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: WRITER });
    await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", "@dana-reyes"], confirm: [true] }).ui);
    expect(teamOf(repo.file("team/team.yml")).members).toEqual([
      { name: "dana-reyes", github: "dana-reyes", roles: [PRODUCT_OWNER] },
      { name: "casey", github: "casey", roles: [] },
    ]);
    expect(readSeen(dir, "Acme/team")?.productOwner).toBe(false);
  });

  it("lists a named product owner whose GitHub name has an underscore, as a managed company account does", async () => {
    world.addUser("jane_acme");
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: { ...WRITER, jane_acme: "write" } });
    await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", "@jane_acme"], confirm: [true] }).ui);
    expect(teamOf(repo.file("team/team.yml")).members).toEqual([
      { name: "jane_acme", github: "jane_acme", roles: [PRODUCT_OWNER] },
      { name: "casey", github: "casey", roles: [] },
    ]);
  });

  it.each([
    ["has only read access", "reader-ray", "reader-ray can't write"],
    ["is not on GitHub", "no-such-person", "isn't a GitHub account"],
    ["is not a name at all", "<b>evil</b>\u202e", "isn't a GitHub account"],
  ])("asks again, before anything is confirmed, when the named product owner %s", async (_why, named, said) => {
    world.addUser("reader-ray");
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: WRITER });
    const { ui, seen } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", named, ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(seen.inputs.filter((title) => title === words.PRODUCT_OWNER_TITLE)).toHaveLength(2);
    const warning = seen.notes.find((note) => note.type === "warning")!.message;
    expect(warning).toContain(said);
    expect(warning).toContain(`\n${words.OWNER_OR_BLANK}`);
    expect(warning).not.toMatch(/[<>\u202e]/);
    expect(seen.confirms).toHaveLength(1);
    expect(seen.confirms[0]!.message).toContain("The product owner will be casey,");
    expect(teamOf(repo.file("team/team.yml")).members).toEqual([{ name: "casey", github: "casey", roles: [PRODUCT_OWNER] }]);
  });

  it("sets nothing up when three names in a row will not do", async () => {
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: WRITER });
    const { ui, seen, writes } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", "nobody-1", "nobody-2", "nobody-3"], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "failed", text: words.NO_PRODUCT_OWNER });
    expect([seen.confirms.length, writes(), repo.commitCount(), savedRepo()]).toEqual([0, 0, 1, undefined]);
  });

  it("leaves everything alone when the person says no", async () => {
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: WRITER });
    const { ui, writes } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [false] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect([writes(), repo.commitCount(), savedRepo()]).toEqual([0, 1, undefined]);
  });

  it("seeds an empty repo first, then commits the rest", async () => {
    const repo = world.addRepo("Acme/team", { access: WRITER });
    const { ui } = person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "Acme/team" });
    expect(repo.commitCount()).toBe(2);
    expect(Object.keys(repo.files()).sort()).toEqual(SETUP_FILES);
    expect(world.unexpected).toEqual([]);
  });

  it("reports a protected main branch in fixed words and connects nothing", async () => {
    const repo = world.addRepo("Acme/team", { files: { "README.md": "x" }, access: WRITER, protectedMain: true });
    const outcome = await run(person(world, { select: [words.OPTION_HAVE], input: ["Acme/team", ""], confirm: [true] }).ui);
    expect(outcome).toEqual({ kind: "failed", text: words.setupRefused("Acme/team") });
    expect([repo.commitCount(), savedRepo(), readSeen(dir, "Acme/team")]).toEqual([1, undefined, undefined]);
    expect(sleeps).toEqual([]);
  });
});

describe("creating a repo for the team", () => {
  it("creates it under the person, asks nothing of GitHub before the yes, and connects", async () => {
    const { ui, seen, writes } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: `casey/${PRODUCT.command}-team` });
    expect(seen.confirms).toHaveLength(1);
    expect(seen.confirms[0]!.writesBefore).toBe(0);
    expect(seen.confirms[0]!.message).toContain(`casey/${PRODUCT.command}-team`);
    expect(writes()).toBeGreaterThan(0);

    const repo = world.repo(`casey/${PRODUCT.command}-team`);
    expect(repo.isPrivate).toBe(true);
    expect(Object.keys(repo.files()).sort()).toEqual(SETUP_FILES);
    expect(repo.file("README.md")).toContain("Rad Agent");
    expect(repo.commitCount()).toBe(2);
    expect(savedRepo()).toBe(`casey/${PRODUCT.command}-team`);
    expect(readSeen(dir, `casey/${PRODUCT.command}-team`)).toMatchObject({ login: "casey", productOwner: true });
  });

  it("offers the person, their organizations and another account", async () => {
    world.addOrg("acme-co");
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, undefined] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.selects[1]!.options).toEqual(["casey", "acme-co", words.OPTION_ANOTHER]);
    expect(world.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("does not offer a managed company account's own name as the owner, which a repo address cannot hold", async () => {
    world.login = "jane_acme";
    world.addOrg("acme-co");
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, undefined] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.selects[1]!.options).toEqual(["acme-co", words.OPTION_ANOTHER]);
  });

  it("creates it under an organization, with the chosen name", async () => {
    world.addOrg("acme-co");
    const { ui } = person(world, { select: [words.OPTION_CREATE, "acme-co"], input: ["claims-team", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "acme-co/claims-team" });
    expect(world.repo("acme-co/claims-team").file("team/team.yml")).toContain("name: claims-team");
  });

  it("makes the person product owner when the one they named cannot write there yet", async () => {
    world.addUser("dana-reyes");
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["team-x", "dana-reyes"], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "casey/team-x" });
    expect(teamOf(world.repo("casey/team-x").file("team/team.yml")).members).toEqual([{ name: "casey", github: "casey", roles: [PRODUCT_OWNER] }]);
    expect(seen.confirms[0]!.message).toContain("If dana-reyes can't write to the new repo yet, you will be the product owner");
    expect(seen.notes.at(-1)!.message).toContain("dana-reyes can't write");
  });

  it("adds no such warning when the person is the product owner", async () => {
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["team-x", "@Casey"], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: "casey/team-x" });
    expect(seen.confirms[0]!.message).not.toContain("can't write");
  });

  it("asks again for a product owner who is not on GitHub, before creating anything", async () => {
    const { ui, seen, writes } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["team-x", "ghost", ""], confirm: [false] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.notes.some((note) => note.type === "warning" && note.message.includes("ghost"))).toBe(true);
    expect([seen.confirms.length, writes()]).toEqual([1, 0]);
  });

  it("asks again for an account that does not exist", async () => {
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, words.OPTION_ANOTHER], input: ["ghost", ""] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.inputs.filter((title) => title === words.ACCOUNT_TITLE)).toHaveLength(2);
    expect(seen.notes.some((n) => n.type === "warning" && n.message.includes("ghost"))).toBe(true);
  });

  it("uses another account once it exists", async () => {
    world.addUser("dana-reyes");
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, words.OPTION_ANOTHER], input: ["ghost", "dana-reyes", "", ""], confirm: [false] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.confirms[0]!.message).toContain(`dana-reyes/${PRODUCT.command}-team`);
  });

  it("says a taken name is taken", async () => {
    world.addRepo(`casey/${PRODUCT.command}-team`, { files: {} });
    const { ui } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "failed", text: words.nameTaken(`casey/${PRODUCT.command}-team`) });
    expect(savedRepo()).toBeUndefined();
  });

  it("asks for a name again when it is not one GitHub takes", async () => {
    const { ui, seen } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["bad name!", "good-name", ""], confirm: [false] });
    expect(await run(ui)).toEqual({ kind: "not-now" });
    expect(seen.confirms[0]!.message).toContain("casey/good-name");
  });

  it("says an organization refuses, and offers to connect a repo an admin made", async () => {
    world.addOrg("locked", { canCreate: false });
    world.addRepo("locked/team", { files: { "team/team.yml": TEAM_YML }, access: { casey: "write" } });
    const declined = person(world, { select: [words.OPTION_CREATE, "locked"], input: ["", ""], confirm: [true, false] });
    expect(await run(declined.ui)).toEqual({ kind: "failed", text: words.notAllowed("locked") });
    expect(declined.seen.confirms).toHaveLength(2);
    expect(declined.seen.confirms[1]!.title).toBe(words.NOT_ALLOWED_TITLE);
    expect(world.requests.some((r) => r.method === "POST" && r.path.endsWith("/orgs/locked/repos"))).toBe(true);

    const accepted = person(world, { select: [words.OPTION_CREATE, "locked"], input: ["", "", "locked/team"], confirm: [true, true] });
    expect(await run(accepted.ui)).toEqual({ kind: "connected", repo: "locked/team" });
    expect(savedRepo()).toBe("locked/team");
  });

  it("waits a moment, three tries in all, while a new repo settles", async () => {
    world.settleNewRepos = 2;
    const { ui } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["", ""], confirm: [true] });
    expect(await run(ui)).toEqual({ kind: "connected", repo: `casey/${PRODUCT.command}-team` });
    expect(sleeps).toEqual([1000, 1000]);
  });

  it("gives up, connecting nothing, when a new repo never settles", async () => {
    world.settleNewRepos = 50;
    const { ui } = person(world, { select: [words.OPTION_CREATE, "casey"], input: ["", ""], confirm: [true] });
    expect(await run(ui)).toMatchObject({ kind: "failed" });
    expect(savedRepo()).toBeUndefined();
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTeamExtension } from "../../../src/extensions/team/index.js";
import { GITHUB_API, type FetchLike } from "../../../src/github/client.js";
import { PRODUCT } from "../../../src/product.js";
import { readSeen } from "../../../src/team/settings.js";
import * as words from "../../../src/team/words.js";
import { createGitHubWorld, type GitHubWorld } from "../../support/github-world.js";
import { TEAM_YML } from "../team/harness.js";
import { createFakePi } from "./fake-pi.js";

const REPO = "dana-reyes/claims-team";
const GUARDED = `gh pr merge 1 -R ${REPO}`;

let root: string;
let dir: string;
let world: GitHubWorld;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "team-ext-"));
  dir = join(root, "state", "builtin", "team");
  world = createGitHubWorld();
  world.addUser("dana-reyes");
  world.addUser("sam-ortiz");
  world.addRepo(REPO, { private: true, files: { "README.md": "hi", "team/team.yml": TEAM_YML }, access: { "sam-ortiz": "write" } });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function connectRepo(repo = REPO): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ repo }));
}

interface Answers {
  select?: Array<string | ((options: string[]) => string | undefined) | undefined>;
  input?: Array<string | undefined>;
  confirm?: boolean[];
  /** Runs when the first confirm is asked, before it is answered. */
  onConfirm?: () => void;
}

/** The extension on a fake pi, as `login`, with a person who gives `answers` in order and a record of what they saw. */
function start(login: string, answers: Answers, over: { fetch?: FetchLike; mode?: "tui" | "print" } = {}) {
  world.login = login;
  const fake = createFakePi({ ...(over.mode ? { mode: over.mode } : {}) });
  createTeamExtension({
    product: PRODUCT,
    stateDir: join(root, "state"),
    env: { GH_TOKEN: "test-token" },
    githubApi: GITHUB_API,
    now: () => new Date("2026-01-02T03:04:05Z"),
    sleep: async () => {},
    fetch: over.fetch ?? world.fetch,
  })(fake.pi);
  const queue = { select: [...(answers.select ?? [])], input: [...(answers.input ?? [])], confirm: [...(answers.confirm ?? [])] };
  const titles: Array<{ title: string; options: string[] }> = [];
  fake.select.mockImplementation(async (...args: unknown[]) => {
    const [title, options] = args as [string, string[]];
    titles.push({ title, options });
    const next = queue.select.shift();
    return typeof next === "function" ? next(options) : next;
  });
  fake.input.mockImplementation(async () => queue.input.shift());
  fake.confirm.mockImplementation(async () => {
    answers.onConfirm?.();
    answers.onConfirm = undefined;
    return queue.confirm.shift() ?? false;
  });
  const command = fake.commands.get("team") as { handler: (args: string, ctx: unknown) => Promise<void> };
  const notes = (): string[] => fake.notify.mock.calls.map((call) => String(call[0]));
  return { fake, run: () => command.handler("", fake.ctx), titles, notes };
}

const pick = (text: string) => (options: string[]): string | undefined => options.find((option) => option.includes(text));
const writes = (): number => world.requests.filter((request) => request.method !== "GET" && request.path !== "/graphql").length;
const sam = (): string => {
  const text = world.repo(REPO).file("team/team.yml")!;
  return text.slice(text.indexOf("sam-ortiz"));
};

describe("/team, nothing connected", () => {
  it("offers the setup and does nothing when put off", async () => {
    const s = start("dana-reyes", { select: [words.OPTION_NOT_NOW] });
    await s.run();
    expect(s.titles[0]!.title).toBe(words.CONNECT_TITLE);
    expect(world.requests).toEqual([]);
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });

  it("connects an existing team repo and remembers who it saw", async () => {
    const s = start("dana-reyes", { select: [words.OPTION_HAVE], input: [REPO] });
    await s.run();
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).repo).toBe(REPO);
    expect(readSeen(dir, REPO)).toMatchObject({ login: "dana-reyes", productOwner: true, mainBranch: "main" });
  });

  it("does nothing without a UI", async () => {
    const s = start("dana-reyes", {}, { mode: "print" });
    await s.run();
    expect(s.fake.select).not.toHaveBeenCalled();
    expect(world.requests).toEqual([]);
  });
});

describe("/team, connected", () => {
  beforeEach(() => connectRepo());

  it("shows the team and, to a product owner, merges a role change on the spot", async () => {
    const s = start("dana-reyes", {
      select: [words.OPTION_ROLES, pick("Sam Ortiz"), words.OPTION_MERGE_NOW],
      input: ["product-owner"],
      confirm: [true],
    });
    await s.run();

    const view = s.titles[0]!;
    expect(view.title).toContain(REPO);
    expect(view.title).toContain("Claims");
    expect(view.title).toContain("Sam Ortiz (@sam-ortiz): no role");
    expect(view.options).not.toContain(words.OPTION_ADD_ME);
    expect(sam()).toContain("product-owner");
    expect(s.notes()).toContain(words.MERGED);
    expect(readSeen(dir, REPO)).toMatchObject({ productOwner: true });
  });

  it("leaves the pull request open when the product owner says so", async () => {
    const s = start("dana-reyes", { select: [words.OPTION_REMOVE, pick("Sam Ortiz"), words.OPTION_LEAVE_OPEN], confirm: [true] });
    await s.run();
    expect(world.repo(REPO).pulls).toHaveLength(1);
    expect(world.repo(REPO).pulls[0]!.state).toBe("open");
    expect(sam()).toContain("sam-ortiz");
    expect(s.notes().some((note) => note.startsWith("Left open"))).toBe(true);
  });

  it("tells someone who is not a product owner who can merge, and offers to add them first", async () => {
    world.addUser("kim-lee");
    world.repo(REPO).access["kim-lee"] = "write";
    const s = start("kim-lee", { select: [words.OPTION_ADD_ME], confirm: [true] });
    await s.run();

    expect(s.titles[0]!.options[0]).toBe(words.OPTION_ADD_ME);
    expect(world.repo(REPO).pulls).toHaveLength(1);
    expect(world.repo(REPO).file("team/team.yml")).not.toContain("kim-lee");
    const told = s.notes().find((note) => note.includes("has to merge"));
    expect(told).toContain("@dana-reyes");
    expect(told).toContain(`https://github.com/${REPO}/pull/1`);
    expect(readSeen(dir, REPO)).toMatchObject({ login: "kim-lee", productOwner: false });
  });

  it("refuses a product owner who cannot write to the repo, before anything is asked of GitHub's pulls", async () => {
    world.addUser("pat-lin");
    const s = start("dana-reyes", { select: [words.OPTION_ADD, words.OPTION_OWNER], input: ["pat-lin", ""], confirm: [true] });
    await s.run();
    expect(s.notes().join("\n")).toContain("can't write");
    expect(s.fake.confirm).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it.each([
    ["removing", { select: [words.OPTION_REMOVE, pick("Dana Reyes")] }],
    ["demoting", { select: [words.OPTION_ROLES, pick("Dana Reyes")], input: [""] }],
  ])("says no before asking for a yes when %s would leave no product owner", async (_what, answers) => {
    const s = start("dana-reyes", { ...answers, confirm: [true] });
    await s.run();
    expect(s.notes()).toContain(words.editRefused("last-owner"));
    expect(s.fake.confirm).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it.each([
    ["has only read access", "read"],
    ["cannot reach the repo at all", undefined],
  ] as const)("does not make someone product owner who %s", async (_why, access) => {
    if (access) world.repo(REPO).access["sam-ortiz"] = access;
    else delete world.repo(REPO).access["sam-ortiz"];
    const s = start("dana-reyes", { select: [words.OPTION_ROLES, pick("Sam Ortiz")], input: ["product-owner"], confirm: [true] });
    await s.run();
    expect(s.notes().join("\n")).toContain("sam-ortiz can't write");
    expect(s.fake.confirm).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it("sets the team up in the connected repo that has no team file, without asking which repo again", async () => {
    const bare = "dana-reyes/new-team";
    world.addRepo(bare, { files: { "README.md": "hi" } });
    connectRepo(bare);
    const s = start("dana-reyes", { select: [words.OPTION_SET_UP], input: [""], confirm: [true] });
    await s.run();
    expect(world.repo(bare).file("team/team.yml")).toContain("dana-reyes");
    expect(s.titles.map((shown) => shown.title)).toEqual([words.noTeamFileTitle(bare)]);
    expect(s.fake.input).toHaveBeenCalledTimes(1);
  });

  it("stops with fresh words when the file changed after it was shown", async () => {
    const s = start("dana-reyes", {
      select: [words.OPTION_REMOVE, pick("Sam Ortiz"), words.OPTION_CLOSE],
      confirm: [true],
      onConfirm: () => world.repo(REPO).write("team/team.yml", `${TEAM_YML}# edited\n`),
    });
    await s.run();
    expect(s.notes()).toContain(words.CHANGED_SINCE);
    expect(world.repo(REPO).pulls).toHaveLength(0);
    expect(s.titles).toHaveLength(3);
  });

  it("says GitHub can't be reached and shows nothing as current", async () => {
    const down: FetchLike = async () => {
      throw new TypeError("offline");
    };
    const s = start("dana-reyes", { select: [words.OPTION_CLOSE] }, { fetch: down });
    await s.run();
    expect(s.titles).toHaveLength(1);
    expect(s.titles[0]!.title).toContain("couldn't reach GitHub");
    expect(s.titles[0]!.options).toEqual([words.OPTION_OTHER_REPO, words.OPTION_CLOSE]);
    expect(readSeen(dir, REPO)).toBeUndefined();
  });

  it("does not throw once the session has been replaced", async () => {
    const s = start("dana-reyes", { select: [() => (s.fake.invalidate(), words.OPTION_ROLES)] });
    await expect(s.run()).resolves.toBeUndefined();
  });
});

describe("the guard", () => {
  const call = (fake: ReturnType<typeof createFakePi>, command: unknown, toolName = "bash") => fake.emit("tool_call", { toolName, input: { command } });

  it("blocks a command that decides for the shared repo, and lets another repo and other tools through", async () => {
    connectRepo();
    const { fake } = start("dana-reyes", {});
    expect(await call(fake, GUARDED)).toEqual({ block: true, reason: words.GUARD_WORDS });
    expect(await call(fake, GUARDED, "powershell")).toMatchObject({ block: true });
    expect(await call(fake, "echo ok")).toBeUndefined();
    expect(await call(fake, 42)).toBeUndefined();
    expect(await fake.emit("tool_call", { toolName: "read", input: { path: GUARDED } })).toBeUndefined();
  });

  it("does nothing while nothing is connected, and counts a repo connected mid-session at once", async () => {
    const { fake } = start("dana-reyes", {});
    expect(await call(fake, GUARDED)).toBeUndefined();
    connectRepo();
    expect(await call(fake, GUARDED)).toMatchObject({ block: true });
  });

  it("lets everything through when the settings cannot be read", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), "{ not json");
    const { fake } = start("dana-reyes", {});
    expect(await call(fake, GUARDED)).toBeUndefined();
  });
});

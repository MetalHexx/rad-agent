import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerWorkCommand } from "../../../src/extensions/work/command.js";
import { createWorkExtension } from "../../../src/extensions/work/index.js";
import { openItem } from "../../../src/extensions/work/open.js";
import { createWorkSession, type AgentSide, type WorkSession } from "../../../src/extensions/work/session.js";
import { GITHUB_API, type FetchLike } from "../../../src/github/client.js";
import type { RunCommand } from "../../../src/github/run.js";
import { PRODUCT } from "../../../src/product.js";
import { readSeen } from "../../../src/team/settings.js";
import * as teamWords from "../../../src/team/words.js";
import type { TextKit } from "../../../src/tui-components/panel/index.js";
import { branchOf, documentPathOf } from "../../../src/work/id.js";
import { requestChanges } from "../../../src/work/decide.js";
import { CHANGED, LABELS, OPTION_CLOSE, OPTION_START } from "../../../src/work/words.js";
import { DAY, REPO, read, seed, setup, type Harness } from "../work/harness.js";
import { createFakePi, fakeTheme, stripAnsi } from "./fake-pi.js";

const ID = "2026-12-17-claim-status";
let root: string;
let h: Harness;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "work-ext-"));
  h = setup();
  const dir = join(root, "state", "builtin", "team");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ repo: REPO }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const teamDir = (): string => join(root, "state", "builtin", "team");
const noKit = async (): Promise<TextKit | undefined> => undefined;

interface Options {
  mode?: "tui" | "rpc" | "print";
  fetch?: FetchLike;
  run?: RunCommand;
  agent?: AgentSide;
  textKit?: () => Promise<TextKit | undefined>;
  env?: NodeJS.ProcessEnv;
}

/** `/work` on a fake pi as `login`; the dialogs answer from queues the test fills. */
function start(login: string, over: Options = {}) {
  h.world.login = login;
  const fake = createFakePi({ mode: over.mode ?? "rpc" });
  const session: WorkSession = createWorkSession({
    teamDir: teamDir(),
    productName: PRODUCT.name,
    env: over.env ?? { GH_TOKEN: "test-token" },
    githubApi: GITHUB_API,
    textKit: over.textKit ?? noKit,
    now: () => new Date(DAY.getTime() + 3 * 3600_000),
    sleep: async () => {},
    fetch: over.fetch ?? h.world.fetch,
    ...(over.run ? { run: over.run } : {}),
  });
  if (over.agent) session.agent = over.agent;
  registerWorkCommand(fake.pi, session);
  const answers = { select: [] as Array<string | ((options: string[], title: string) => string | undefined) | undefined>, input: [] as Array<string | undefined>, confirm: [] as boolean[] };
  const asked: Array<{ title: string; options: string[] }> = [];
  const confirms: Array<{ title: string; message: string }> = [];
  fake.select.mockImplementation(async (...args: unknown[]) => {
    const [title, options] = args as [string, string[]];
    asked.push({ title, options });
    const next = answers.select.shift();
    return typeof next === "function" ? next(options, title) : next;
  });
  fake.input.mockImplementation(async () => answers.input.shift());
  fake.confirm.mockImplementation(async (...args: unknown[]) => {
    confirms.push({ title: String(args[0]), message: String(args[1]) });
    return answers.confirm.shift() ?? false;
  });
  const command = fake.commands.get("work") as { handler: (args: string, ctx: unknown) => Promise<void> };
  const notes = (): string[] => fake.notify.mock.calls.map((call) => String(call[0]));
  return { fake, session, answers, asked, confirms, notes, run: () => command.handler("", fake.ctx) };
}

const label = (action: keyof typeof LABELS) => (options: string[]): string | undefined => options.find((option) => option === LABELS[action]);
const row = (text: string) => (options: string[]): string | undefined => options.find((option) => option.includes(text));
const requests = (): number => h.world.requests.length;
const merges = (): number => h.world.requests.filter((r) => r.method === "PUT" && r.path.endsWith("/merge")).length;

describe("the startup notice", () => {
  /** Lets the background check finish: it starts on `setImmediate` and then talks to the in-memory GitHub. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  function extension(login: string, over: { mode?: "tui" | "rpc" | "print"; env?: NodeJS.ProcessEnv; fetch?: FetchLike } = {}) {
    h.world.login = login;
    const fake = createFakePi({ mode: over.mode ?? "tui" });
    createWorkExtension({
      product: PRODUCT,
      stateDir: join(root, "state"),
      env: over.env ?? { GH_TOKEN: "test-token" },
      githubApi: GITHUB_API,
      textKit: noKit,
      sleep: async () => {},
      fetch: over.fetch ?? h.world.fetch,
    })(fake.pi);
    return fake;
  }

  it("says what waits, once, and remembers the role", async () => {
    await seed(h, ID, { title: "Claim status" });
    await seed(h, "2026-12-17-second", { title: "Second" });
    const fake = extension("dana-reyes");
    await fake.emit("session_start", { reason: "startup" });
    await settle();

    expect(fake.notify).toHaveBeenCalledTimes(1);
    expect(fake.notify.mock.calls[0]![0]).toBe("2 intents are waiting for you to decide. Open /work to see them.");
    expect(readSeen(teamDir(), REPO)).toMatchObject({ login: "dana-reyes", productOwner: true });
    expect(fake.sendUserMessage).not.toHaveBeenCalled();
    expect(fake.sendMessage).not.toHaveBeenCalled();
  });

  it("tells the person whose intent needs revision", async () => {
    await seed(h, ID, { title: "Claim status", author: "erin-ng" });
    h.as("dana-reyes");
    const requested = await requestChanges(await read(h, ID), ["Name an owner"], h.env());
    expect(requested.ok).toBe(true);
    const author = extension("erin-ng");
    await author.emit("session_start", { reason: "startup" });
    await settle();
    expect(author.notify.mock.calls.map((call) => call[0])).toEqual(["1 of your intents needs revision. Open /work to see it."]);
  });

  it("says nothing when nothing waits", async () => {
    const quiet = extension("erin-ng");
    await seed(h, ID, { title: "Claim status", author: "dana-reyes" });
    await quiet.emit("session_start", { reason: "startup" });
    await settle();
    expect(quiet.notify).not.toHaveBeenCalled();
  });

  it.each([
    ["offline", { env: { GH_TOKEN: "t", PI_OFFLINE: "1" } }, "startup"],
    ["a print session", { mode: "print" as const }, "startup"],
    ["a reload", {}, "reload"],
  ])("makes no request for %s", async (_name, over, reason) => {
    await seed(h, ID, { title: "Claim status" });
    const before = requests();
    const fake = extension("dana-reyes", over);
    await fake.emit("session_start", { reason });
    await settle();
    expect(requests()).toBe(before);
    expect(fake.notify).not.toHaveBeenCalled();
  });

  it("makes no request when no team is connected", async () => {
    rmSync(join(teamDir(), "settings.json"));
    const fake = extension("dana-reyes");
    await fake.emit("session_start", { reason: "startup" });
    await settle();
    expect(requests()).toBe(0);
  });

  it("says nothing when GitHub fails", async () => {
    await seed(h, ID, { title: "Claim status" });
    const fake = extension("dana-reyes", { fetch: async () => Promise.reject(new Error("network down")) });
    await fake.emit("session_start", { reason: "startup" });
    await settle();
    expect(fake.notify).not.toHaveBeenCalled();
  });

  it("says nothing once the session it started in has been replaced or its context is stale", async () => {
    await seed(h, ID, { title: "Claim status" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fake = extension("dana-reyes", { fetch: async (...args) => (await gate, h.world.fetch(...args)) });
    await fake.emit("session_start", { reason: "startup" });
    await fake.emit("session_start", { reason: "reload" });
    release();
    await settle();
    expect(fake.notify).not.toHaveBeenCalled();

    const stale = extension("dana-reyes");
    await stale.emit("session_start", { reason: "startup" });
    stale.invalidate();
    await settle();
    expect(stale.notify).not.toHaveBeenCalled();
  });

  it("registers the guard, so it protects the repo without the team built-in", async () => {
    const fake = extension("dana-reyes");
    const blocked = await fake.emit("tool_call", { input: { command: `gh pr merge 1 -R ${REPO}` } });
    expect(blocked?.block).toBe(true);
  });
});

describe("/work", () => {
  it("lists what waits first, oldest first, then what else is open, with the person's options last", async () => {
    await seed(h, "2026-12-16-older", { title: "Older" });
    await seed(h, ID, { title: "Claim status" });
    await seed(h, "2026-12-17-mine", { title: "My draft", author: "dana-reyes", submitted: false });
    const t = start("dana-reyes");
    t.answers.select.push(undefined);
    await t.run();

    const { title, options } = t.asked[0]!;
    expect(options.map((option) => option.split(" (")[0])).toEqual(["Older", "Claim status", "My draft", OPTION_CLOSE]);
    expect(options[0]).toMatch(/^Older \(waiting for you, asked by erin-ng, .+ ago\)$/);
    expect(options[2]).toMatch(/^My draft \(draft, .+ ago\)$/);
    expect(title).toContain("2 items wait for you");
    expect(title).toContain("1 more is open");
  });

  it("offers New Intent only when the agent can take it, and hands the idea over", async () => {
    const agent: AgentSide = { start: vi.fn(async () => {}), handOver: vi.fn(async () => {}), brief: vi.fn(async () => undefined) };
    const plain = start("dana-reyes");
    plain.answers.select.push(undefined);
    await plain.run();
    expect(plain.asked).toHaveLength(0);
    expect(plain.notes()).toEqual(["Nothing is waiting for you and nothing else is open."]);

    const t = start("dana-reyes", { agent });
    t.answers.select.push(label("close") as never);
    t.answers.select[0] = (options) => options.find((option) => option === OPTION_START);
    t.answers.input.push("  a way to track claims  ");
    await t.run();
    expect(t.asked[0]!.options).toEqual([OPTION_START, OPTION_CLOSE]);
    expect(agent.start).toHaveBeenCalledWith("a way to track claims", t.fake.ctx);
  });

  it("shows at most 20 lines and says how many more there are", async () => {
    for (let i = 0; i < 22; i += 1) await seed(h, `2026-12-17-item-${String(i).padStart(2, "0")}`, { title: `Item ${i}` });
    const t = start("dana-reyes");
    t.answers.select.push(undefined);
    await t.run();
    expect(t.asked[0]!.options).toHaveLength(21);
    expect(t.asked[0]!.title).toContain("2 more aren't listed");
    expect(t.asked[0]!.title).not.toContain("ask the agent");
  });

  it("says GitHub can't be reached and shows no list", async () => {
    const t = start("dana-reyes", { fetch: async () => Promise.reject(new Error("network down")) });
    await t.run();
    expect(t.asked).toHaveLength(0);
    expect(t.notes()[0]).toMatch(/^Couldn't look at the work/);
    expect(t.fake.notify.mock.calls[0]![1]).toBe("error");
  });

  it("connects first when nothing is connected, and stops when the person says not now", async () => {
    rmSync(join(teamDir(), "settings.json"));
    const t = start("dana-reyes");
    t.answers.select.push(teamWords.OPTION_NOT_NOW);
    await t.run();
    expect(t.asked.map((a) => a.title)).toEqual([teamWords.CONNECT_TITLE]);
    expect(requests()).toBe(0);
  });
});

describe("an item over RPC", () => {
  async function opens(t: ReturnType<typeof start>, title: string): Promise<void> {
    t.answers.select.unshift(row(title) as never);
    await t.run();
  }

  it("is accepted after one yes: a product owner's accept merges it with both names", async () => {
    await seed(h, ID, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n" });
    const t = start("dana-reyes");
    t.answers.select.push(label("accept") as never);
    t.answers.confirm.push(true);
    await opens(t, "Claim status");

    const shown = t.asked[1]!;
    expect(shown.title).toContain("Show where a claim stands.");
    expect(shown.title).toContain("Waiting for a product owner to decide. Asked by erin-ng");
    expect(shown.title).toContain(`https://github.com/${REPO}/pull/`);
    expect(shown.options).toEqual(["Accept", "Decline", "Open on GitHub", "Close"]);
    expect(t.confirms).toHaveLength(1);
    expect(t.confirms[0]!.message).toContain("Claim status");
    expect(merges()).toBe(1);
    expect(h.repo.pulls[0]!.merged).toBe(true);
    expect(t.notes().at(-1)).toMatch(/^Accepted: Claim status/);
    expect(h.world.unexpected).toEqual([]);
  });

  it("is declined with a reason after one yes", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes");
    t.answers.select.push(label("decline") as never);
    t.answers.input.push("Not this quarter");
    t.answers.confirm.push(true);
    await opens(t, "Claim status");

    expect(t.confirms[0]!.message).toContain("Not this quarter");
    expect(h.repo.pulls[0]).toMatchObject({ state: "closed", merged: false });
    expect(h.repo.pulls[0]!.comments.at(-1)!.body).toBe("Declined: Not this quarter");
    expect(t.notes().at(-1)).toMatch(/^Declined\./);
  });

  it("goes back to the panel on a no, and a blank reason asks for nothing", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes");
    t.answers.select.push(label("accept") as never, label("decline") as never, label("close") as never);
    t.answers.confirm.push(false);
    t.answers.input.push("   ");
    await opens(t, "Claim status");

    expect(t.asked).toHaveLength(4);
    expect(merges()).toBe(0);
    expect(h.repo.pulls[0]!.state).toBe("open");
  });

  it("is submitted without a question", async () => {
    await seed(h, ID, { title: "Claim status", author: "erin-ng", submitted: false });
    const t = start("erin-ng");
    t.answers.select.push(label("submit") as never);
    await opens(t, "Claim status");

    expect(t.confirms).toHaveLength(0);
    expect(h.repo.pulls).toHaveLength(1);
    expect(t.notes().at(-1)).toMatch(/^Submitted to dana-reyes and sam-ortiz\./);
  });

  it("never offers Accept, Request changes or Decline to someone who isn't a product owner", async () => {
    await seed(h, ID, { title: "Claim status", author: "sam-ortiz" });
    const agent: AgentSide = { start: vi.fn(), handOver: vi.fn(), brief: vi.fn(async () => undefined) };
    for (const over of [{}, { agent }]) {
      const t = start("erin-ng", over);
      t.answers.select.push(label("close") as never);
      await opens(t, "Claim status");
      const options = t.asked[1]!.options;
      expect(options).not.toContain("Accept");
      expect(options).not.toContain("Request changes");
      expect(options).not.toContain("Decline");
      expect(options.includes("Ask Agent")).toBe(over.agent !== undefined);
    }
  });

  it("shows the new version when the intent changed under the person, and keeps a typed reason", async () => {
    await seed(h, ID, { title: "Claim status", body: "# Claim status\n\nFirst version.\n" });
    const t = start("dana-reyes");
    t.answers.select.push(label("decline") as never, label("close") as never);
    t.answers.input.push("Not this quarter");
    t.fake.confirm.mockImplementationOnce(async () => {
      h.repo.write(documentPathOf(ID), "---\nversion: 1\ntitle: Claim status\n---\n\n# Claim status\n\nSecond version.\n", branchOf(ID));
      return true;
    });
    await opens(t, "Claim status");

    expect(t.notes()).toContain(CHANGED);
    expect(t.asked[2]!.title).toContain("Second version.");
    expect(h.repo.pulls[0]!.state).toBe("open");
    expect(t.fake.ctx.ui.getEditorText()).toBe("Not this quarter");
  });

  it("does not overwrite what the person already has in the input box", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes");
    const ui = t.fake.ctx.ui;
    ui.setEditorText("half a thought");
    ui.setEditorText.mockClear();
    t.answers.select.push(label("decline") as never, label("close") as never);
    t.answers.input.push("Not this quarter");
    t.fake.confirm.mockImplementationOnce(async () => {
      h.repo.write(documentPathOf(ID), "changed under you\n", branchOf(ID));
      return true;
    });
    await opens(t, "Claim status");
    expect(ui.setEditorText).not.toHaveBeenCalled();
  });

  it("opens GitHub and leaves the panel open, and gives the link when no browser opens", async () => {
    await seed(h, ID, { title: "Claim status" });
    const calls: string[][] = [];
    const run: RunCommand = async (file, args) => {
      calls.push([file, ...args]);
      return { code: calls.length === 1 ? 0 : 1, stdout: "", stderr: "" };
    };
    const t = start("dana-reyes", { run });
    t.answers.select.push(label("github") as never, label("github") as never, label("close") as never);
    await opens(t, "Claim status");

    expect(calls).toHaveLength(2);
    expect(calls[0]!.join(" ")).toContain(`https://github.com/${REPO}/pull/`);
    expect(t.asked).toHaveLength(4);
    expect(t.notes().at(-1)).toMatch(/^Couldn't open a browser\. The address is https:\/\/github\.com\//);
  });

  it("hands Ask Agent, Request changes and Revise to the agent without touching what the agent has read", async () => {
    await seed(h, ID, { title: "Claim status" });
    const agent: AgentSide = { start: vi.fn(), handOver: vi.fn(async () => {}), brief: vi.fn(async () => undefined) };
    const t = start("dana-reyes", { agent });
    t.answers.select.push(label("request-changes") as never);
    await opens(t, "Claim status");
    expect(agent.handOver).toHaveBeenCalledWith("request-changes", expect.objectContaining({ id: ID }), t.fake.ctx);
    expect(t.notes().at(-1)).toBe("Tell the agent what needs to change. It will write the changes up and show you before anything is sent to erin-ng.");
    expect(t.session.read.size).toBe(0);
    expect(merges()).toBe(0);
  });

  it.each([
    ["erin-ng", "Nothing is submitted until you choose Submit."],
    ["dana-reyes", "Nothing is accepted until you choose Accept."],
  ])("says which button takes %s's own draft further when they revise it", async (login, until) => {
    await seed(h, ID, { title: "Claim status", author: login, submitted: false });
    const t = start(login, { agent: { start: vi.fn(), handOver: vi.fn(async () => {}), brief: vi.fn(async () => undefined) } });
    t.answers.select.push(label("revise") as never);
    await opens(t, "Claim status");
    expect(t.notes().at(-1)).toBe(`The agent will revise this with you. ${until}`);
  });

  it("returns the text and the link when there is no UI", async () => {
    await seed(h, ID, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n" });
    const t = start("dana-reyes", { mode: "print" });
    const result = await openItem(t.session, ID, t.fake.ctx as never);
    expect(result.text).toContain("Show where a claim stands.");
    expect(result.text).toContain(`https://github.com/${REPO}/pull/`);
    expect(t.fake.select).not.toHaveBeenCalled();
  });

  it("does not throw on a stale context", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes");
    t.fake.invalidate();
    await expect(openItem(t.session, ID, t.fake.ctx as never)).resolves.toMatchObject({ text: expect.any(String) });
    await expect(t.run()).resolves.toBeUndefined();
    expect(merges()).toBe(0);
  });
});

describe("the panel in the terminal", () => {
  const KEYS: Record<string, string> = {
    "tui.select.cancel": "\u001b",
    "tui.select.confirm": "\r",
    "tui.editor.cursorRight": "\u001b[C",
    "tui.select.down": "\u001b[B",
  };

  interface Shown {
    component: { render(width: number): string[]; handleInput(data: string): void };
    options: { overlay?: boolean; blocked?: { kind: string; message: string } };
    tui: { terminal: { rows: number }; requestRender: ReturnType<typeof vi.fn> };
    done: (id: string) => void;
    text: () => string;
  }

  function terminal(t: ReturnType<typeof start>): Shown[] {
    const shown: Shown[] = [];
    t.fake.custom.mockImplementation((factory: unknown, options: unknown) => {
      return new Promise((resolve) => {
        const tui = { terminal: { rows: 40 }, requestRender: vi.fn() };
        const keybindings = { matches: (data: string, id: string) => KEYS[id] === data };
        const component = (factory as (...args: unknown[]) => Shown["component"])(tui, fakeTheme, keybindings, resolve);
        shown.push({ component, options: options as Shown["options"], tui, done: resolve as never, text: () => stripAnsi(component.render(88).join("\n")) });
      }) as never;
    });
    return shown;
  }

  const choose = (panel: Shown, action: string): void => {
    for (let i = 0; i < 10 && !panel.text().includes(`[> ${action} <]`); i += 1) panel.component.handleInput("\u001b[C");
    panel.component.handleInput("\r");
  };

  const agentWith = (brief: AgentSide["brief"]): AgentSide => ({ start: vi.fn(), handOver: vi.fn(), brief });
  const until = async (check: () => unknown): Promise<void> => vi.waitFor(() => expect(check()).toBeTruthy());

  it("opens an overlay that tells the terminal pi is waiting, and accepts through it", async () => {
    await seed(h, ID, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n" });
    const t = start("dana-reyes", { mode: "tui" });
    const panels = terminal(t);
    t.answers.select.push(row("Claim status") as never);
    t.answers.confirm.push(true);
    const running = t.run();
    await until(() => panels.length === 1);

    expect(panels[0]!.options.overlay).toBe(true);
    expect(panels[0]!.options.blocked).toEqual({ kind: "question", message: "Waiting for you to decide on Claim status" });
    expect(panels[0]!.text()).toContain("Show where a claim stands.");
    choose(panels[0]!, "Accept");
    await running;
    expect(h.repo.pulls[0]!.merged).toBe(true);
  });

  it("closes on Escape and draws without pi's text kit", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes", { mode: "tui", textKit: async () => undefined });
    const panels = terminal(t);
    t.answers.select.push(row("Claim status") as never);
    const running = t.run();
    await until(() => panels.length === 1);
    expect(panels[0]!.text()).toContain("Claim status");
    panels[0]!.component.handleInput("\u001b");
    await running;
    expect(merges()).toBe(0);
  });

  it("shows a briefing that arrives late, only for someone who can decide on another's intent", async () => {
    await seed(h, ID, { title: "Claim status" });
    let arrive!: (points: string[]) => void;
    const brief = vi.fn(() => new Promise<string[] | undefined>((resolve) => (arrive = resolve)));
    const t = start("dana-reyes", { mode: "tui", agent: agentWith(brief) });
    const panels = terminal(t);
    t.answers.select.push(row("Claim status") as never);
    const running = t.run();
    await until(() => panels.length === 1);

    expect(panels[0]!.text()).toContain("Writing the briefing");
    arrive(["Is the owner named?"]);
    await until(() => panels[0]!.text().includes("Is the owner named?"));
    expect(panels[0]!.tui.requestRender).toHaveBeenCalled();
    panels[0]!.component.handleInput("\u001b");
    await running;
  });

  it("shows that a briefing failed, and cancels it when the panel closes", async () => {
    await seed(h, ID, { title: "Claim status" });
    const failing = start("dana-reyes", { mode: "tui", agent: agentWith(async () => undefined) });
    const first = terminal(failing);
    failing.answers.select.push(row("Claim status") as never);
    const running = failing.run();
    await until(() => first.length === 1 && first[0]!.text().includes("could not be written"));
    first[0]!.component.handleInput("\u001b");
    await running;

    let signal!: AbortSignal;
    const slow = start("dana-reyes", { mode: "tui", agent: agentWith((_item, _ctx, s) => ((signal = s), new Promise(() => {}))) });
    const second = terminal(slow);
    slow.answers.select.push(row("Claim status") as never);
    const closing = slow.run();
    await until(() => second.length === 1 && signal !== undefined);
    expect(signal.aborted).toBe(false);
    second[0]!.component.handleInput("\u001b");
    await closing;
    expect(signal.aborted).toBe(true);
  });

  it("asks for no briefing for a product owner's own intent, for someone who can't decide, or without an agent", async () => {
    await seed(h, ID, { title: "Claim status", author: "erin-ng" });
    await seed(h, "2026-12-17-owned", { title: "Owned", author: "dana-reyes" });
    const brief = vi.fn(async () => ["a point"]);
    const cases: Array<[string, string, Options]> = [
      ["dana-reyes", "Owned", { agent: agentWith(brief) }],
      ["erin-ng", "Claim status", { agent: agentWith(brief) }],
      ["dana-reyes", "Claim status", {}],
    ];
    for (const [login, title, over] of cases) {
      const t = start(login, { mode: "tui", ...over });
      const panels = terminal(t);
      t.answers.select.push(row(title) as never);
      const running = t.run();
      await until(() => panels.length === 1);
      expect(panels[0]!.text()).not.toContain("NEEDS YOUR JUDGMENT");
      panels[0]!.component.handleInput("\u001b");
      await running;
    }
    expect(brief).not.toHaveBeenCalled();
  });

  it("survives a render after the session was replaced", async () => {
    await seed(h, ID, { title: "Claim status" });
    const t = start("dana-reyes", { mode: "tui" });
    const panels = terminal(t);
    t.answers.select.push(row("Claim status") as never);
    const running = t.run();
    await until(() => panels.length === 1);
    Object.defineProperty(panels[0]!.tui.terminal, "rows", {
      get() {
        throw new Error("stale");
      },
    });
    expect(() => panels[0]!.component.render(88)).not.toThrow();
    panels[0]!.component.handleInput("\u001b");
    await running;
  });
});

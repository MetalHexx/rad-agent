import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { createAgentSide } from "../../../src/extensions/work/agent.js";
import { createWorkSession, type WorkSession } from "../../../src/extensions/work/session.js";
import { registerWorkTools } from "../../../src/extensions/work/tools.js";
import { GITHUB_API, type FetchLike } from "../../../src/github/client.js";
import { PRODUCT } from "../../../src/product.js";
import { REPO_REGISTRY } from "../../../src/registry/settings.js";
import { builtinDir } from "../../../src/settings/index.js";
import { TEAM } from "../../../src/team/settings.js";
import { WORK_ITEM, WORK_ITEMS } from "../../../src/work/awareness.js";
import { WORK } from "../../../src/work/words.js";
import { smallRegistries } from "../../support/registry-fixtures.js";
import { DAY, REPO, setup, type Harness } from "../work/harness.js";
import { createFakePi, fakeTheme, stripAnsi } from "./fake-pi.js";

/** Where one test runs: a temp folder that holds the state, and an in-memory GitHub. The test deletes `root`. */
export interface Place {
  root: string;
  h: Harness;
}

/** A built-in's own folder. */
export const folderOf = (root: string, name: string): string => builtinDir(join(root, "state"), name);

/** A place with the team's repo connected. */
export function connectedPlace(): Place {
  const root = mkdtempSync(join(tmpdir(), "work-agent-"));
  mkdirSync(folderOf(root, TEAM), { recursive: true });
  writeFileSync(join(folderOf(root, TEAM), "settings.json"), JSON.stringify({ repo: REPO }));
  return { root, h: setup() };
}

export function connectRegistry(root: string): void {
  const dir = folderOf(root, REPO_REGISTRY);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ registry: "Acme/registry" }));
  writeFileSync(join(dir, "registry.json"), JSON.stringify(smallRegistries.uses));
}

export interface Options {
  mode?: "tui" | "rpc" | "print";
  fetch?: FetchLike;
  idle?: boolean;
}

type Execute = (id: string, params: unknown, signal: AbortSignal | undefined, update: undefined, ctx: unknown) => Promise<{ content: Array<{ text: string }> }>;

/** GitHub when there is no network. */
export const unreachable: FetchLike = async () => Promise.reject(new TypeError("fetch failed"));

/** The work extension's tools and agent side on a fake pi, as `login`; the dialogs answer from queues the test fills. */
export function buildAgent({ root, h }: Place, login: string, over: Options = {}) {
  h.world.login = login;
  const fake = createFakePi({
    mode: over.mode ?? "rpc",
    ...(over.idle !== undefined ? { idle: over.idle } : {}),
  });
  const session: WorkSession = createWorkSession({
    teamDir: folderOf(root, TEAM),
    productName: PRODUCT.name,
    env: { GH_TOKEN: "test-token" },
    githubApi: GITHUB_API,
    textKit: async () => undefined,
    now: () => new Date(DAY.getTime() + 3 * 3600_000),
    sleep: async () => {},
    fetch: over.fetch ?? h.world.fetch,
  });
  const options = { workDir: folderOf(root, WORK), registryDir: folderOf(root, REPO_REGISTRY) };
  const tools = registerWorkTools(fake.pi, session, options);
  const agent = createAgentSide(fake.pi, session, { ...options, turnOn: tools.turnOn });
  session.agent = agent;
  const answers = { select: [] as Array<((options: string[]) => string | undefined) | undefined>, input: [] as string[], confirm: [] as boolean[] };
  const titles: string[] = [];
  const confirms: Array<{ title: string; message: string }> = [];
  fake.select.mockImplementation(async (...args: unknown[]) => {
    titles.push(String(args[0]));
    const next = answers.select.shift();
    return typeof next === "function" ? next(args[1] as string[]) : next;
  });
  fake.input.mockImplementation(async () => answers.input.shift());
  fake.confirm.mockImplementation(async (...args: unknown[]) => {
    confirms.push({ title: String(args[0]), message: String(args[1]) });
    return answers.confirm.shift() ?? false;
  });
  const call = async (name: string, params: unknown): Promise<string> => {
    const tool = fake.tools.get(name) as { execute: Execute };
    return (await tool.execute("call", params, undefined, undefined, fake.ctx)).content[0]!.text;
  };
  const notes = (): string[] => fake.notify.mock.calls.map((made) => String(made[0]));
  return { fake, session, agent, answers, titles, confirms, notes, item: (params: unknown) => call(WORK_ITEM, params), items: () => call(WORK_ITEMS, {}) };
}

const KEYS: Record<string, string> = {
  "tui.select.cancel": "\u001b",
  "tui.select.confirm": "\r",
  "tui.editor.cursorRight": "\u001b[C",
  "tui.select.down": "\u001b[B",
};

/** One panel that was put on screen. */
export interface ShownPanel {
  component: { render(width: number): string[]; handleInput(data: string): void };
  options: { overlay?: boolean; blocked?: { kind: string; message: string } };
  tui: { terminal: { rows: number }; requestRender: () => void };
  text: () => string;
}

/** Gives a fake pi a terminal to put panels on. They are listed as they open, and each waits for a key. */
export function terminal({ fake }: { fake: ReturnType<typeof createFakePi> }): ShownPanel[] {
  const shown: ShownPanel[] = [];
  fake.custom.mockImplementation((factory: unknown, options: unknown) => {
    return new Promise((resolve) => {
      const tui = { terminal: { rows: 60 }, requestRender: vi.fn() };
      const keybindings = { matches: (data: string, id: string) => KEYS[id] === data };
      const component = (factory as (...args: unknown[]) => ShownPanel["component"])(tui, fakeTheme, keybindings, resolve);
      shown.push({ component, options: options as ShownPanel["options"], tui, text: () => stripAnsi(component.render(98).join("\n")) });
    }) as never;
  });
  return shown;
}

/** Moves to a button and presses it. */
export function choose(panel: ShownPanel, action: string): void {
  for (let i = 0; i < 10 && !panel.text().includes(`[> ${action} <]`); i += 1) panel.component.handleInput(KEYS["tui.editor.cursorRight"]!);
  panel.component.handleInput(KEYS["tui.select.confirm"]!);
}

export const until = async (check: () => unknown): Promise<void> => vi.waitFor(() => expect(check()).toBeTruthy());

/** Everything a write could have changed in the in-memory repo. */
export const repoState = (h: Harness): string => JSON.stringify([h.repo.branches().map((branch) => [branch, h.repo.head(branch)]), h.repo.pulls]);

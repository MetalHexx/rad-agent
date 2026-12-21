import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { createFakePi } from "./fake-pi.js";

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
  model?: unknown;
  complete?: (...args: unknown[]) => Promise<unknown>;
}

type Execute = (id: string, params: unknown, signal: AbortSignal | undefined, update: undefined, ctx: unknown) => Promise<{ content: Array<{ text: string }> }>;

/** GitHub when there is no network. */
export const unreachable: FetchLike = async () => Promise.reject(new TypeError("fetch failed"));

/** The work extension's tools and agent side on a fake pi, as `login`; the dialogs answer from queues the test fills. */
export function buildAgent({ root, h }: Place, login: string, over: Options = {}) {
  h.world.login = login;
  const fake = createFakePi({
    mode: over.mode ?? "rpc",
    ...("model" in over ? { model: over.model } : {}),
    ...(over.idle !== undefined ? { idle: over.idle } : {}),
    ...(over.complete ? { complete: over.complete } : {}),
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
  const answers = { select: [] as Array<((options: string[]) => string | undefined) | undefined>, confirm: [] as boolean[] };
  const confirms: Array<{ title: string; message: string }> = [];
  fake.select.mockImplementation(async (...args: unknown[]) => {
    const next = answers.select.shift();
    return typeof next === "function" ? next(args[1] as string[]) : next;
  });
  fake.confirm.mockImplementation(async (...args: unknown[]) => {
    confirms.push({ title: String(args[0]), message: String(args[1]) });
    return answers.confirm.shift() ?? false;
  });
  const call = async (name: string, params: unknown): Promise<string> => {
    const tool = fake.tools.get(name) as { execute: Execute };
    return (await tool.execute("call", params, undefined, undefined, fake.ctx)).content[0]!.text;
  };
  return { fake, session, agent, answers, confirms, item: (params: unknown) => call(WORK_ITEM, params), items: () => call(WORK_ITEMS, {}) };
}

/** Everything a write could have changed in the in-memory repo. */
export const repoState = (h: Harness): string => JSON.stringify([h.repo.branches().map((branch) => [branch, h.repo.head(branch)]), h.repo.pulls]);

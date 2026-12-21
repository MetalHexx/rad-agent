import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBrandingExtension } from "../../../src/extensions/branding/index.js";
import { createRepoRegistryExtension } from "../../../src/extensions/repo-registry/index.js";
import { createWorkExtension } from "../../../src/extensions/work/index.js";
import { createWelcomeExtension } from "../../../src/extensions/welcome/index.js";
import { PRODUCT } from "../../../src/product.js";
import { generateRegistry, makeGitRepo, makeWorktree, type RegistryDocument } from "../../support/registry-fixtures.js";
import { createFakePi } from "./fake-pi.js";

/**
 * What the repo registry adds to every request when it is connected, in tokens at four characters each: the tool
 * definitions, one snippet line and the habit bullets, and the largest orientation section.
 *
 * Measured when this was written, give or take a token or two (the figure moves with the length of the temp folder's
 * name): connected about 1,666 tokens (1,241 for tools, snippets and bullets plus a 425-token registered section);
 * with habits in the section instead, 1,525 (949 plus 576). The largest awareness block is 425 tokens, or 576 with
 * habits. The tool figure includes the provider's `{ type: "function", function: ... }` framing. The ceiling rose
 * once, from 1,400 to 1,700, when the write tool arrived (about 310 tokens): a new capability, not text creep. From
 * this figure on, never raise a ceiling to make this pass: shorten the text.
 */
const CONNECTED_CEILING_TOKENS = 1700;
const AWARENESS_CEILING_TOKENS = 600;

/**
 * What the work extension adds to every request, in the same tokens: its section in its tags plus the loading tool as a
 * provider sends it, for the longest of its three texts, with and without a custom system prompt. Measured at 99 for a
 * product owner, 97 for anyone else on a team and 78 with none connected, when this was written. The full tool is not part of it: it joins the request only once someone starts using
 * work items, and its own definition has a ceiling, which it fills: new text there takes the place of old.
 */
const WORK_CEILING_TOKENS = 100;
const WORK_ITEM_CEILING_TOKENS = 450;

const tokens = (text: string): number => Math.ceil(text.length / 4);
const pad = (prefix: string, length: number): string => prefix + "a".repeat(length - prefix.length);
const asJson = (value: unknown): string => JSON.stringify(value, null, 1);

interface ToolDef {
  name: string;
  description: string;
  parameters: unknown;
  promptSnippet?: string;
  promptGuidelines?: string[];
}

const UMBRELLA = pad("umbrella-", 40);
const DOMAIN = pad("domain-", 40);
const BOUND_DOMAIN = pad("bound-domain-", 40);
const TARGET = pad("target-", 40);
const SIBLINGS = Array.from({ length: 25 }, (_, i) => pad(`sibling-${i}-`, 40));
const BOUND = Array.from({ length: 30 }, (_, i) => pad(`bound-${i}-`, 40));
const DESCRIPTION = "A domain description that keeps going well past the cap. ".repeat(8);

/** A 500-repo registry plus the long names and long text that make the awareness block as large as it can get. */
function registryDocument(): RegistryDocument {
  const doc = generateRegistry({ umbrellas: 5, domainsPerUmbrella: 10, reposPerDomain: 10 });
  const repos = doc["repos"] as Record<string, unknown>;
  const groups = doc["repo_groups"] as Record<string, unknown>;
  for (const name of [TARGET, ...SIBLINGS, ...BOUND]) {
    repos[name] = { remote: `https://github.com/Acme/${name}`, github: `Acme/${name}`, default_branch: "main", description: `The ${name} repository` };
  }
  groups[UMBRELLA] = { kind: "domain", description: "An umbrella", members: [] };
  groups[DOMAIN] = { kind: "domain", description: DESCRIPTION, members: [TARGET, ...SIBLINGS], parent: UMBRELLA };
  groups[BOUND_DOMAIN] = { kind: "domain", description: "Bound repos", members: BOUND, parent: UMBRELLA };
  return doc;
}

let root: string;
let stateDir: string;
const folders = { elsewhere: "", unregistered: "", bound: "", registered: "" };

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rr-budget-"));
  stateDir = join(root, "state");
  const dir = join(stateDir, "builtin", "repo-registry");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), asJson({ registry: "Acme/registry" }));
  writeFileSync(join(dir, "registry.json"), asJson(registryDocument()));

  folders.elsewhere = join(root, "elsewhere");
  mkdirSync(folders.elsewhere);

  folders.unregistered = makeGitRepo(join(root, "unregistered"), { origin: `https://github.com/${"o".repeat(40)}/${"n".repeat(80)}` });

  folders.bound = join(root, "bound");
  mkdirSync(folders.bound);
  const bindings = Object.fromEntries(BOUND.map((name) => [name, { path: join(folders.bound, name), boundAt: "2026-12-01T00:00:00.000Z" }]));
  writeFileSync(join(dir, "registry.local.json"), asJson({ bindings }));

  const mainRoot = join(root, "m".repeat(Math.max(1, 80 - root.length - 1)));
  makeGitRepo(mainRoot, { origin: `https://github.com/Acme/${TARGET}` });
  folders.registered = makeWorktree(mainRoot, join(root, "worktree"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function load(cwd: string, customPrompt?: string) {
  const fake = createFakePi({ mode: "print", cwd, ...(customPrompt ? { systemPrompt: { customPrompt } } : {}) });
  createRepoRegistryExtension({
    product: PRODUCT,
    stateDir,
    env: {},
    githubApi: "http://127.0.0.1:1",
    run: async () => ({ code: 1, stdout: "", stderr: "" }),
  })(fake.pi);
  return fake;
}

async function sectionAt(cwd: string, customPrompt?: string): Promise<string> {
  const fake = load(cwd, customPrompt);
  await fake.emit("session_start", { reason: "startup" });
  const event = (await fake.emit("before_agent_start")) as { systemPromptOptions: { sections: Record<string, string> } };
  const section = event.systemPromptOptions.sections["repo_registry"];
  if (section === undefined) throw new Error(`no section for ${cwd}`);
  return `<repo_registry>\n${section}\n</repo_registry>`;
}

/**
 * Definitions always reach the model; the snippet line and the bullets only when pi builds its own prompt. A
 * definition is measured as a provider sends it, `{ type: "function", function: { ... } }`, so the framing counts.
 */
function toolTokens(withSnippets: boolean): number {
  const tools = [...load(folders.elsewhere).tools.values()] as ToolDef[];
  const wire = (def: ToolDef): string =>
    JSON.stringify({ type: "function", function: { name: def.name, description: def.description, parameters: def.parameters } });
  let total = tools.reduce((sum, def) => sum + tokens(wire(def)), 0);
  if (!withSnippets) return total;
  total += tools.reduce((sum, def) => sum + tokens(`- ${def.name}: ${def.promptSnippet ?? ""}`), 0);
  const bullets = new Set(tools.flatMap((def) => def.promptGuidelines ?? []));
  return total + [...bullets].reduce((sum, bullet) => sum + tokens(`- ${bullet}`), 0);
}

const STANDINGS = [
  ["elsewhere", () => folders.elsewhere, "You're outside any registered repo"],
  ["unregistered", () => folders.unregistered, "This repo ("],
  ["bound folder", () => folders.bound, "This folder holds 30 repos"],
  ["registered", () => folders.registered, "You're in "],
] as const;

async function largestSection(customPrompt?: string): Promise<{ tokens: number; where: string }> {
  let best = { tokens: 0, where: "" };
  for (const [where, cwd, opening] of STANDINGS) {
    const section = await sectionAt(cwd(), customPrompt);
    expect(section, `the ${where} fixture must be the case it names`).toContain(opening);
    if (tokens(section) > best.tokens) best = { tokens: tokens(section), where };
  }
  return best;
}

describe("prompt budget", () => {
  it("keeps what a connected session adds within the ceiling", async () => {
    const plain = await largestSection();
    const total = toolTokens(true) + plain.tokens;
    expect(total, `connected: ${toolTokens(true)} tool tokens + ${plain.tokens} section tokens (${plain.where}) = ${total}`).toBeLessThanOrEqual(CONNECTED_CEILING_TOKENS);
  });

  it("keeps it within the ceiling when a custom system prompt moves the habits into the section", async () => {
    const habits = await largestSection("my own prompt");
    const total = toolTokens(false) + habits.tokens;
    expect(total, `habits included: ${toolTokens(false)} tool tokens + ${habits.tokens} section tokens (${habits.where}) = ${total}`).toBeLessThanOrEqual(
      CONNECTED_CEILING_TOKENS,
    );
  });

  it("keeps the largest awareness block within its ceiling", async () => {
    const registered = await sectionAt(folders.registered);
    expect(registered).toContain("worktree");
    expect(registered).toContain("+5 more");
    const withHabits = await sectionAt(folders.registered, "my own prompt");
    const largest = Math.max(tokens(registered), tokens(withHabits));
    expect(largest, `awareness: ${tokens(registered)} tokens, ${tokens(withHabits)} with habits`).toBeLessThanOrEqual(AWARENESS_CEILING_TOKENS);
  });

  it("costs nothing when branding and welcome are the only extensions", async () => {
    const fake = createFakePi();
    createBrandingExtension({ product: PRODUCT, version: "0.1.0", piVersion: "1.8.0" })(fake.pi);
    createWelcomeExtension({ product: PRODUCT })(fake.pi);
    await fake.emit("session_start", { reason: "startup" });
    const event = (await fake.emit("before_agent_start")) as { systemPromptOptions: { sections: Record<string, string> } };
    expect([...fake.tools.keys()]).toEqual([]);
    expect(event.systemPromptOptions.sections).toEqual({});
  });
});

describe("work items prompt budget", () => {
  const OWNER = { repo: "Acme/team", login: "dana-reyes", productOwner: true, mainBranch: "main" };

  /** The extension as it loads for a person with the team connected (or not) and the role last seen. */
  function work(state: "owner" | "member" | "none", customPrompt?: string) {
    const stateDir = join(root, `work-${state}-${customPrompt === undefined ? "plain" : "custom"}`);
    const team = join(stateDir, "builtin", "team");
    mkdirSync(team, { recursive: true });
    if (state !== "none") {
      writeFileSync(join(team, "settings.json"), asJson({ repo: OWNER.repo }));
      writeFileSync(join(team, "seen.json"), asJson({ ...OWNER, productOwner: state === "owner" }));
    }
    const fake = createFakePi({ mode: "print", ...(customPrompt ? { systemPrompt: { customPrompt } } : {}) });
    createWorkExtension({ product: PRODUCT, stateDir, env: {}, githubApi: "http://127.0.0.1:1", textKit: async () => undefined })(fake.pi);
    return fake;
  }

  const wire = (def: ToolDef): string => JSON.stringify({ type: "function", function: { name: def.name, description: def.description, parameters: def.parameters } });

  async function measured(state: "owner" | "member" | "none", customPrompt?: string): Promise<number> {
    const fake = work(state, customPrompt);
    await fake.emit("session_start", { reason: "startup" });
    const event = (await fake.emit("before_agent_start")) as { systemPromptOptions: { sections: Record<string, string> } };
    const section = event.systemPromptOptions.sections["work_items"];
    if (section === undefined) throw new Error("no work_items section");
    return tokens(`<work_items>\n${section}\n</work_items>`) + tokens(wire(fake.tools.get("work_items") as ToolDef));
  }

  it("keeps all three texts within the ceiling, with and without a custom system prompt", async () => {
    for (const custom of [undefined, "my own prompt"]) {
      for (const state of ["owner", "member", "none"] as const) {
        const total = await measured(state, custom);
        expect(total, `${state}${custom ? " with a custom prompt" : ""}: ${total} tokens`).toBeLessThan(WORK_CEILING_TOKENS);
      }
    }
  });

  it("keeps the full tool out of the request until it is loaded, and small once it is", async () => {
    const fake = work("owner");
    await fake.emit("session_start", { reason: "startup" });
    expect(fake.getActiveTools()).not.toContain("work_item");
    expect((fake.tools.get("work_item") as { defaultActive?: boolean }).defaultActive).toBe(false);
    const definition = tokens(wire(fake.tools.get("work_item") as ToolDef));
    expect(definition, `work_item: ${definition} tokens`).toBeLessThanOrEqual(WORK_ITEM_CEILING_TOKENS);
  });
});

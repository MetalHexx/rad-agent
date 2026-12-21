import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_GITHUB_API_URL } from "../../src/product.js";
import { createGitHubWorld } from "../support/github-world.js";
import { startGitHubWorldServer, type GitHubWorldServer } from "../support/github-world-server.js";
import { ptyAvailable, startPty, type PtySession } from "../support/pty.js";
import { mergeEnv, radAgentCommand, startRpc, type RpcRecord, type RpcSession } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";
import { REPO, seed, setup, type Harness } from "../unit/work/harness.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const WAIT = 60_000;
const WAITING = "2026-12-17-claim-status";
const OTHER = "2026-12-17-second-idea";

type Step = (request: RpcRecord) => Record<string, unknown>;
const select = (text: string): Step => (r) => ({ value: (r.options as string[]).find((option) => option.includes(text)) });
const confirm = (confirmed: boolean): Step => () => ({ confirmed });
const input = (value: string): Step => () => ({ value });

describe("work", () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let h: Harness;
  let server: GitHubWorldServer;
  let session: RpcSession | undefined;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
    h = setup();
    h.world.addUser("dana-reyes");
    server = await startGitHubWorldServer(h.world);
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const dir = join(sandbox.stateDir, "builtin", "team");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ repo: REPO }));
  });

  afterEach(async () => {
    await session?.close();
    session = undefined;
    await Promise.all([stub.close(), server.close()]);
    await sandbox.dispose();
  });

  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ [ENV_GITHUB_API_URL]: server.url, GH_TOKEN: "dummy-sign-in", ...extra });
  const open = (args: string[] = [], extra: NodeJS.ProcessEnv = {}): RpcSession => (session = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS, ...args], sandbox, env(extra)));
  const started = (rpc: RpcSession) => rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", WAIT);
  const notices = (rpc: RpcSession): string[] => rpc.records.filter((r) => r.method === "notify").map((r) => String(r.message));

  /** Runs `/work` and answers its dialogs in turn; resolves once `until` is seen in a notice (or shortly after the last answer when there is none). */
  async function work(rpc: RpcSession, steps: Step[], until?: string): Promise<void> {
    await started(rpc);
    rpc.send({ type: "prompt", message: "/work" });
    const answered = new Set<unknown>();
    for (const step of steps) {
      const ask = await rpc.waitFor((r) => r.type === "extension_ui_request" && ["select", "input", "confirm"].includes(String(r.method)) && !answered.has(r.id), WAIT);
      answered.add(ask.id);
      rpc.send({ type: "extension_ui_response", id: ask.id, ...step(ask) });
    }
    if (until === undefined) await new Promise((resolve) => setTimeout(resolve, 1_000));
    else await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "notify" && String(r.message).includes(until), WAIT);
  }

  const expectNoTrouble = (): void => {
    expect(h.world.unexpected).toEqual([]);
    expect(server.authorized).toEqual([]);
  };

  it("lists a waiting intent, and a product owner accepts it after one yes", async () => {
    h.world.login = "erin-ng";
    await seed(h, WAITING, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n" });
    h.world.login = "dana-reyes";
    const rpc = open();
    await work(rpc, [select("Claim status"), select("Accept"), confirm(true)], "Accepted: Claim status");

    const lists = rpc.records.filter((r) => r.method === "select");
    expect(String(lists[0]!.title)).toContain("1 item waits for you");
    expect(String(lists[1]!.title)).toContain("Show where a claim stands.");
    expect(h.repo.pulls[0]!.merged).toBe(true);
    expect(h.repo.file(`work/2026/${WAITING}/intent.md`, "main")).toContain("Show where a claim stands.");
    const merge = h.world.requests.find((r) => r.method === "PUT" && r.path.endsWith("/merge"))!;
    expect(JSON.stringify(merge.body)).toContain("Asked by erin-ng. Accepted by dana-reyes.");
    expectNoTrouble();
  });

  it("declines another with a reason", async () => {
    await seed(h, OTHER, { title: "Second idea" });
    h.world.login = "dana-reyes";
    const rpc = open();
    await work(rpc, [select("Second idea"), select("Decline"), input("Not this quarter"), confirm(true)], "Declined.");

    expect(h.repo.pulls[0]).toMatchObject({ state: "closed", merged: false });
    expect(h.repo.pulls[0]!.comments.map((c) => c.body)).toContain("Declined: Not this quarter");
    expectNoTrouble();
  });

  it("never offers a person who isn't a product owner the decisions", async () => {
    await seed(h, WAITING, { title: "Claim status", author: "sam-ortiz" });
    h.world.login = "erin-ng";
    const rpc = open();
    await work(rpc, [select("Claim status"), select("Close")]);

    const panel = rpc.records.filter((r) => r.method === "select")[1]!;
    expect(panel.options).toEqual(["Ask Agent", "Open on GitHub", "Close"]);
    expectNoTrouble();
  });

  it("says at startup what waits, and says nothing otherwise", async () => {
    await seed(h, WAITING, { title: "Claim status" });
    h.world.login = "dana-reyes";
    const rpc = open();
    await rpc.waitFor((r) => r.method === "notify" && String(r.message).includes("1 intent is waiting for you to decide"), WAIT);
    await rpc.close();
    session = undefined;

    h.world.login = "erin-ng";
    const quiet = open();
    await started(quiet);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(notices(quiet).filter((text) => text.includes("/work"))).toEqual([]);
    expectNoTrouble();
  });

  it("makes no request at startup with --offline", async () => {
    await seed(h, WAITING, { title: "Claim status" });
    h.world.login = "dana-reyes";
    const before = h.world.requests.length;
    const rpc = open(["--offline"]);
    await started(rpc);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(h.world.requests.length).toBe(before);
    expect(notices(rpc).filter((text) => text.includes("/work"))).toEqual([]);
  });

  it("carries only work_items at first, and work_item from the next request after work_items is called", async () => {
    await stub.close();
    stub = await startStubModel({
      reply: (request) => (request.toolNames.includes("work_item") ? { text: "Tell me about the problem." } : { toolCall: { name: "work_items", arguments: {} } }),
    });
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const rpc = open(["--offline"]);
    await started(rpc);
    rpc.send({ id: "p1", type: "prompt", message: "I have an idea for the team" });
    await rpc.waitFor((r) => r.type === "agent_end", WAIT);
    expect(stub.requests).toHaveLength(2);
    expect(stub.requests[0]!.toolNames).toContain("work_items");
    expect(stub.requests[0]!.toolNames).not.toContain("work_item");
    expect(stub.requests[1]!.toolNames).toEqual(expect.arrayContaining(["work_items", "work_item"]));
    const result = JSON.stringify(stub.requests[1]!.messages);
    expect(result).toContain("The work_item tool is loaded now");
  });
});

const runnable = ptyAvailable();

describe.skipIf(!runnable)(`the panel in a real terminal${runnable ? "" : " (skipped: needs a pty launcher; there is none on Windows)"}`, () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let server: GitHubWorldServer | undefined;
  let pty: PtySession | undefined;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
  });
  afterEach(async () => {
    pty?.kill();
    pty = undefined;
    await Promise.all([stub.close(), server?.close()]);
    server = undefined;
    await sandbox.dispose();
  });

  it("opens, scrolls and closes with Escape", async () => {
    const h = setup();
    h.world.addUser("dana-reyes");
    const body = `# Claim status\n\n${Array.from({ length: 90 }, (_, i) => `Line number ${i + 1} of the intent.`).join("\n\n")}\n`;
    await seed(h, WAITING, { title: "Claim status", body });
    h.world.login = "dana-reyes";
    server = await startGitHubWorldServer(h.world);
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const dir = join(sandbox.stateDir, "builtin", "team");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ repo: REPO }));

    pty = startPty([...radAgentCommand(), ...STUB_ARGS], mergeEnv(sandbox.env, env(server.url)), sandbox.cwd);
    await pty.waitForOutput("Open /work to see it", WAIT);
    pty.write("/work");
    await new Promise((resolve) => setTimeout(resolve, 500));
    pty.write("\r");
    // The first Enter may only complete the command name; a second one runs it.
    await pty.waitForOutput("1 item waits for you", 5_000).catch(async () => {
      pty!.write("\r");
      await pty!.waitForOutput("1 item waits for you", WAIT);
    });
    pty.write("\r");
    await pty.waitForOutput("Line number 1 of the intent.", WAIT);
    for (let i = 0; i < 40; i += 1) pty.write("\u001b[B");
    await pty.waitForOutput("(more above)", WAIT);
    pty.write("\u001b");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    pty.write("typed-after-the-panel");
    await pty.waitForOutput("typed-after-the-panel", WAIT);
  });

  it("shows the briefing in the open panel when the model answers", async () => {
    await stub.close();
    stub = await startStubModel({ reply: () => ({ text: "- BRIEFING-LINE who pays for the extra checks?" }) });
    const h = setup();
    h.world.addUser("dana-reyes");
    await seed(h, WAITING, { title: "Claim status", body: "# Claim status\n\nShow where a claim stands.\n" });
    h.world.login = "dana-reyes";
    server = await startGitHubWorldServer(h.world);
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const dir = join(sandbox.stateDir, "builtin", "team");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ repo: REPO }));

    pty = startPty([...radAgentCommand(), ...STUB_ARGS], mergeEnv(sandbox.env, env(server.url)), sandbox.cwd);
    await pty.waitForOutput("Open /work to see it", WAIT);
    pty.write("/work");
    await new Promise((resolve) => setTimeout(resolve, 500));
    pty.write("\r");
    await pty.waitForOutput("1 item waits for you", 5_000).catch(async () => {
      pty!.write("\r");
      await pty!.waitForOutput("1 item waits for you", WAIT);
    });
    pty.write("\r");
    await pty.waitForOutput("NEEDS YOUR JUDGMENT", WAIT);
    await pty.waitForOutput("BRIEFING-LINE who pays for the extra checks?", WAIT);
  });
});

function env(url: string): NodeJS.ProcessEnv {
  return { [ENV_GITHUB_API_URL]: url, GH_TOKEN: "dummy-sign-in" };
}

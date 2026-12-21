import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_GITHUB_API_URL } from "../../src/product.js";
import { TEAM_YML } from "../unit/team/harness.js";
import * as words from "../../src/team/words.js";
import { createGitHubWorld, type GitHubWorld } from "../support/github-world.js";
import { startGitHubWorldServer, type GitHubWorldServer } from "../support/github-world-server.js";
import { runOnce, startRpc, type RpcRecord, type RpcSession } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel, type StubRequest, type StubReply } from "../support/stub-model-server.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const REPO = "dana-reyes/claims-team";
const WAIT = 60_000;

type Step = (request: RpcRecord) => Record<string, unknown>;
const select = (text: string): Step => (r) => ({ value: (r.options as string[]).find((option) => option.includes(text)) });
const input = (value: string): Step => () => ({ value });
const confirm = (confirmed: boolean): Step => () => ({ confirmed });

describe("/team", () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let world: GitHubWorld;
  let server: GitHubWorldServer;
  let teamDir: string;
  /** What the stub model plays, chosen by the test; unset, it echoes. */
  let reply: ((req: StubRequest) => StubReply | undefined) | undefined;

  beforeEach(async () => {
    reply = undefined;
    sandbox = await createSandbox();
    stub = await startStubModel({ reply: (req) => reply?.(req) });
    world = createGitHubWorld();
    world.addUser("dana-reyes");
    world.addUser("sam-ortiz");
    server = await startGitHubWorldServer(world);
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    teamDir = join(sandbox.stateDir, "builtin", "team");
  });

  afterEach(async () => {
    await Promise.all([stub.close(), server.close()]);
    await sandbox.dispose();
  });

  const env = (): NodeJS.ProcessEnv => ({ [ENV_GITHUB_API_URL]: server.url, GH_TOKEN: "dummy-sign-in", PI_OFFLINE: "1" });

  async function connectedTo(repo: string): Promise<void> {
    await mkdir(teamDir, { recursive: true });
    await writeFile(join(teamDir, "settings.json"), JSON.stringify({ repo }));
  }

  /** Runs `/team` and answers its dialogs in turn; resolves once `until` is seen in a notice. */
  async function team(steps: Step[], until: string): Promise<{ rpc: RpcSession; notices: string[] }> {
    const rpc = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS], sandbox, env());
    try {
      await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", WAIT);
      rpc.send({ type: "prompt", message: "/team" });
      const answered = new Set<unknown>();
      for (const step of steps) {
        const ask = await rpc.waitFor((r) => r.type === "extension_ui_request" && ["select", "input", "confirm"].includes(String(r.method)) && !answered.has(r.id), WAIT);
        answered.add(ask.id);
        rpc.send({ type: "extension_ui_response", id: ask.id, ...step(ask) });
      }
      await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "notify" && String(r.message).includes(until), WAIT);
    } finally {
      await rpc.close();
    }
    const notices = rpc.records.filter((r) => r.method === "notify").map((r) => String(r.message));
    return { rpc, notices };
  }

  function expectNoTrouble(): void {
    expect(world.unexpected).toEqual([]);
    expect(server.authorized).toEqual([]);
  }

  it("creates a team repo for someone with nothing connected", async () => {
    world.login = "dana-reyes";
    const { notices } = await team(
      [select(words.OPTION_CREATE), select("dana-reyes"), input("claims-team"), input(""), confirm(true)],
      "Your team uses",
    );

    expect(notices.join("\n")).toContain(REPO);
    expect(JSON.parse(await readFile(join(teamDir, "settings.json"), "utf8")).repo).toBe(REPO);
    const file = world.repo(REPO).file("team/team.yml")!;
    expect(file).toContain("github: dana-reyes");
    expect(file).toContain("product-owner");
    expectNoTrouble();
  });

  it("connects someone to their team's repo and says where they stand", async () => {
    world.login = "sam-ortiz";
    world.addRepo(REPO, { private: true, files: { "team/team.yml": TEAM_YML }, access: { "sam-ortiz": "write" } });
    const said = `Connected to ${REPO}. You are on the team as a team member.`;
    const { notices } = await team([select(words.OPTION_HAVE), input(`https://github.com/${REPO}`)], said);
    // Whole and in one piece: over RPC no colour code may end up in the text.
    expect(notices).toContain(said);
    expect(notices.join("\n")).not.toContain("Share this address");
    expectNoTrouble();
  });

  it("changes a role as a product owner through to the merge", async () => {
    world.login = "dana-reyes";
    world.addRepo(REPO, { private: true, files: { "README.md": "hi", "team/team.yml": TEAM_YML }, access: { "sam-ortiz": "write" } });
    await connectedTo(REPO);

    const { rpc } = await team(
      [select(words.OPTION_ROLES), select("Sam Ortiz"), input("product-owner"), confirm(true), select(words.OPTION_APPROVE_NOW)],
      "Done. Sam Ortiz is now a product owner.",
    );
    expect(rpc.records.find((r) => r.method === "confirm")).toMatchObject({
      title: "Make Sam Ortiz (@sam-ortiz) a product owner?",
      message: `This sends the change to ${REPO} on GitHub for review.\nNow: team member\nAfter: product owner`,
    });

    const repo = world.repo(REPO);
    expect(repo.pulls).toHaveLength(1);
    expect(repo.pulls[0]!.merged).toBe(true);
    expect(repo.file("team/team.yml")!.slice(repo.file("team/team.yml")!.indexOf("sam-ortiz"))).toContain("product-owner");
    expectNoTrouble();
  });

  it("adds someone who can't write to the repo as a team member after refusing them as a product owner", async () => {
    world.login = "dana-reyes";
    world.addRepo(REPO, { private: true, files: { "README.md": "hi", "team/team.yml": TEAM_YML }, access: { "sam-ortiz": "write" } });
    world.addUser("erin-ng");
    await connectedTo(REPO);

    const { notices } = await team(
      [select(words.OPTION_ADD), input("erin-ng"), input("Erin Ng"), select(words.OPTION_OWNER), select(words.OPTION_MEMBER), confirm(true), select(words.OPTION_APPROVE_NOW)],
      "Done. Erin Ng is on the team.",
    );
    expect(notices).toEqual([
      words.cantJoinAsOwner("erin-ng", REPO),
      `Done. Erin Ng is on the team.\nerin-ng also needs access to ${REPO} on GitHub: https://github.com/${REPO}/settings/access`,
    ]);
    expect(world.repo(REPO).file("team/team.yml")).toContain("github: erin-ng");
    expectNoTrouble();
  });

  describe("the guard, with the real agent", () => {
    function toolReplyFor(command: string): (req: StubRequest) => StubReply | undefined {
      return (req) => ((req.messages.at(-1) as { role?: string }).role === "tool" ? { text: "finished" } : { toolCall: { name: "bash", arguments: { command } } });
    }
    it("blocks a merge of the shared repo's pull request with the fixed words, and still runs an ordinary command", async () => {
      await connectedTo(REPO);

      reply = toolReplyFor(`gh pr merge 1 -R ${REPO}`);
      const blocked = await runOnce(["-p", "merge it", ...STUB_ARGS, "--no-session"], sandbox, env());
      expect(blocked.code, blocked.stderr).toBe(0);
      expect(JSON.stringify(stub.requests.at(-1)!.messages)).toContain(words.guardWords(true));

      reply = toolReplyFor("echo ok-from-the-shell");
      const ordinary = await runOnce(["-p", "say it", ...STUB_ARGS, "--no-session"], sandbox, env());
      expect(ordinary.code, ordinary.stderr).toBe(0);
      const sent = JSON.stringify(stub.requests.at(-1)!.messages);
      expect(sent).toContain("ok-from-the-shell");
      expect(sent).not.toContain("Blocked on purpose");
      expectNoTrouble();
    });
  });

  it("leaves everything else working when -builtin:team is set", async () => {
    await mkdir(join(sandbox.stateDir, "agent"), { recursive: true });
    const commandNames = async (): Promise<string[]> => {
      const rpc = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS], sandbox, env());
      try {
        await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", WAIT);
        rpc.send({ type: "get_commands", id: "c1" });
        const answer = await rpc.waitFor((r) => r.type === "response" && r.id === "c1", WAIT);
        return (answer.data as { commands: Array<{ name: string }> }).commands.map((command) => command.name);
      } finally {
        await rpc.close();
      }
    };
    expect(await commandNames()).toContain("team");

    await writeFile(join(sandbox.stateDir, "agent", "settings.json"), JSON.stringify({ extensions: ["-builtin:team"] }));
    const names = await commandNames();
    expect(names).not.toContain("team");
    expect(names).toContain("repo-registry");
    const hello = await runOnce(["-p", "hello", ...STUB_ARGS, "--no-session"], sandbox, env());
    expect(hello.code, hello.stderr).toBe(0);
    expect(hello.stdout).toContain("stub reply: hello");
  });
});

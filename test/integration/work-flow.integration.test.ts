import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_GITHUB_API_URL } from "../../src/product.js";
import * as teamWords from "../../src/team/words.js";
import { fetchItem } from "../../src/work/item.js";
import { UNKNOWN_ACTION } from "../../src/work/words.js";
import { createGitHubWorld, type GitHubWorld } from "../support/github-world.js";
import { startGitHubWorldServer, type GitHubWorldServer } from "../support/github-world-server.js";
import { runOnce, startRpc, type RpcRecord, type RpcSession } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel, type StubReply, type StubRequest } from "../support/stub-model-server.js";
import { REPO, seed, setup, type Harness } from "../unit/work/harness.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const WAIT = 60_000;
const RUN = 240_000;
const WAITING = "2026-12-17-claim-status";

/** Dana decides; Sam asks. */
const DANA_AND_SAM = `version: 1
name: Claims
members:
  - name: Dana Reyes
    github: dana-reyes
    roles: [product-owner]
  - name: Sam Ortiz
    github: sam-ortiz
    roles: []
`;

const INTENT = "# Claim status\n\nShow where a claim stands.\n";
const REVISED = "# Claim status\n\nShow where a claim stands, and who last touched it.\n";
const CHANGES = ["Say what the extra checks cost.", "Name who may see a claim's status."];

type Step = (request: RpcRecord) => Record<string, unknown>;
/** Picks an option of a list, or a button of an intent once what the panel says holds every one of `shown`. */
const select =
  (text: string, ...shown: string[]): Step =>
  (r) => {
    for (const part of shown) expect(r.title).toContain(part);
    return { value: (r.options as string[]).find((option) => option.includes(text)) };
  };
const confirm = (confirmed: boolean): Step => () => ({ confirmed });
const input = (value: string): Step => () => ({ value });

type Script = (request: StubRequest) => StubReply | undefined;
/** How many tool results the conversation holds: each script below reads it as "which step am I on". */
const toolResults = (request: StubRequest): number => request.messages.filter((m) => (m as { role?: string }).role === "tool").length;
/** The id the app told the model about, in the text it was handed. */
const idIn = (request: StubRequest): string => /(\d{4}-\d{2}-\d{2}-[a-z0-9-]+)/.exec(JSON.stringify(request.messages))?.[1] ?? "no-id-found";
const toolCall = (name: string, args: Record<string, unknown>): StubReply => ({ toolCall: { name, arguments: args } });

describe("work, from the idea to the decision", () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let world: GitHubWorld;
  let server: GitHubWorldServer;
  let script: Script | undefined;
  let session: RpcSession | undefined;

  const teamDir = (): string => join(sandbox.stateDir, "builtin", "team");

  async function startWorld(next: GitHubWorld): Promise<void> {
    world = next;
    server = await startGitHubWorldServer(world);
  }

  beforeEach(async () => {
    script = undefined;
    sandbox = await createSandbox();
    stub = await startStubModel({ reply: (request) => script?.(request) });
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
  });

  afterEach(async () => {
    await session?.close();
    session = undefined;
    await Promise.all([stub.close(), server?.close()]);
    await sandbox.dispose();
  });

  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ [ENV_GITHUB_API_URL]: server.url, GH_TOKEN: "dummy-sign-in", ...extra });
  const open = (extra: NodeJS.ProcessEnv = {}): RpcSession => (session = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS], sandbox, env(extra)));
  const started = (rpc: RpcSession) => rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", WAIT);
  const notice = (rpc: RpcSession, text: string) => rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "notify" && String(r.message).includes(text), WAIT);
  const finished = (rpc: RpcSession, already = 0) => waitForEnds(rpc, already + 1);

  /** Waits until pi has ended `count` turns. */
  function waitForEnds(rpc: RpcSession, count: number): Promise<RpcRecord> {
    return rpc.waitFor(() => rpc.records.filter((r) => r.type === "agent_end").length >= count, WAIT * 2);
  }

  /** Answers the app's dialogs in the order they come, each exactly once. */
  function answerer(rpc: RpcSession): (step: Step) => Promise<void> {
    const answered = new Set<unknown>();
    return async (step) => {
      const ask = await rpc.waitFor((r) => r.type === "extension_ui_request" && ["select", "input", "confirm"].includes(String(r.method)) && !answered.has(r.id), WAIT);
      answered.add(ask.id);
      rpc.send({ type: "extension_ui_response", id: ask.id, ...step(ask) });
    };
  }

  const connect = async (repo: string): Promise<void> => {
    await mkdir(teamDir(), { recursive: true });
    await writeFile(join(teamDir(), "settings.json"), JSON.stringify({ repo }));
  };

  const expectNoTrouble = (): void => {
    expect(world.unexpected).toEqual([]);
    expect(server.authorized).toEqual([]);
  };

  async function twoPeople(): Promise<Harness> {
    const h = setup({ team: DANA_AND_SAM });
    await startWorld(h.world);
    await connect(REPO);
    return h;
  }

  it(
    "alone: an idea becomes a merged intent, with who asked and who accepted in the commit",
    async () => {
      const world = createGitHubWorld();
      world.addUser("dana-reyes");
      world.login = "dana-reyes";
      await startWorld(world);

      // The model loads the tools (which sets the team up), then saves the intent, then says it is done.
      script = (request) => {
        switch (toolResults(request)) {
          case 0:
            return toolCall("work_items", {});
          case 1:
            return toolCall("work_item", { action: "save", title: "Claim status", text: INTENT });
          default:
            return { text: "Saved." };
        }
      };
      const rpc = open();
      const answer = answerer(rpc);
      await started(rpc);
      rpc.send({ type: "prompt", message: "I have an idea: show where a claim stands" });
      // No team yet: create one after a yes, then accept the saved intent on the spot.
      await answer(select(teamWords.OPTION_CREATE));
      await answer(select("dana-reyes"));
      await answer(input("claims-team"));
      await answer(input(""));
      await answer(confirm(true));
      await answer(select("Accept", "> Saved as a draft. Choose Accept when it's ready."));
      await answer(confirm(true));
      await finished(rpc);

      const repo = world.repo("dana-reyes/claims-team");
      expect(repo.pulls).toHaveLength(1);
      expect(repo.pulls[0]).toMatchObject({ merged: true });
      const merge = world.requests.find((r) => r.method === "PUT" && r.path.endsWith("/merge"))!;
      expect(JSON.stringify(merge.body)).toContain("Asked by dana-reyes. Accepted by dana-reyes.");
      expect(stub.requests.at(-1)!.toolNames).toContain("work_item");
      expectNoTrouble();
    },
    RUN,
  );

  it(
    "two people: submitted, two changes requested, revised, submitted again, the agent asked, accepted",
    async () => {
      const h = await twoPeople();
      let id = "";

      // Sam: the model loads the tools and saves; Sam submits it from the panel.
      script = (request) => {
        switch (toolResults(request)) {
          case 0:
            return toolCall("work_items", {});
          case 1:
            return toolCall("work_item", { action: "save", title: "Claim status", text: INTENT });
          default:
            return { text: "Saved." };
        }
      };
      h.world.login = "sam-ortiz";
      let rpc = open();
      let answer = answerer(rpc);
      await started(rpc);
      rpc.send({ type: "prompt", message: "I have an idea: show where a claim stands" });
      await answer(select("Submit", "> Saved as a draft. Nobody has been asked to look at it yet. Choose Submit to send it."));
      await finished(rpc);
      expect(h.repo.pulls).toHaveLength(1);
      expect(h.repo.pulls[0]!.requested).toEqual(["dana-reyes"]);
      // Submit worked, so the agent's turn ended there: the model was asked twice (to load the tools and to save) and not a third time to say so.
      expect(stub.requests).toHaveLength(2);
      id = h.repo.branches().find((branch) => branch.startsWith("work/"))!.slice("work/".length);
      await rpc.close();

      // Dana: told at startup, opens it, hands it to the model, which requests two changes after a yes.
      script = (request) => (toolResults(request) === 0 ? toolCall("work_item", { action: "request_changes", id: idIn(request), changes: CHANGES }) : { text: "Requested." });
      h.world.login = "dana-reyes";
      rpc = open();
      answer = answerer(rpc);
      await notice(rpc, "1 intent is waiting for you to decide");
      rpc.send({ type: "prompt", message: "/work" });
      await answer(select("Claim status"));
      await answer(select("Request changes"));
      await notice(rpc, "Tell the agent what needs to change");
      rpc.send({ type: "prompt", message: "It needs the cost of the extra checks and who may see a status." });
      await answer(confirm(true));
      await notice(rpc, "Changes requested.");
      await finished(rpc);
      expect(h.repo.pulls[0]!.reviews.map((review) => review.state)).toEqual(["CHANGES_REQUESTED"]);
      // The person was told on screen, so the agent's turn ended there: the model was asked once more, to send, and not again to say so.
      expect(stub.requests).toHaveLength(3);
      await rpc.close();

      // Sam: told at startup, picks Revise, the model saves the new text, and Sam submits it again.
      script = (request) => (toolResults(request) === 0 ? toolCall("work_item", { action: "save", id: idIn(request), title: "Claim status", text: REVISED }) : { text: "Revised." });
      h.world.login = "sam-ortiz";
      rpc = open();
      answer = answerer(rpc);
      await notice(rpc, "1 of your intents needs revision");
      rpc.send({ type: "prompt", message: "/work" });
      await answer(select("Claim status"));
      await answer(select("Revise", `WHAT DANA-REYES ASKED YOU TO CHANGE\n\n1. ${CHANGES[0]!}\n\n2. ${CHANGES[1]!}`));
      await answer(select("Submit", "> Saved. dana-reyes hasn't been asked to look again. Choose Submit to send it.", "CHANGED SINCE DANA-REYES REQUESTED CHANGES"));
      await finished(rpc);
      await rpc.close();

      // Dana asks the agent: it speaks first, with nothing typed, from what was asked and what changed since. Then Dana accepts.
      script = () => ({ text: "Sam answered one of your two changes." });
      h.world.login = "dana-reyes";
      rpc = open();
      answer = answerer(rpc);
      await notice(rpc, "1 intent is waiting for you to decide");
      const asked = stub.requests.length;
      rpc.send({ type: "prompt", message: "/work" });
      await answer(select("Claim status"));
      await answer(select("Ask Agent"));
      await notice(rpc, "Asking the agent about this intent");
      await finished(rpc);
      expect(stub.requests).toHaveLength(asked + 1);
      const told = JSON.stringify(stub.requests.at(-1)!.messages);
      for (const part of ["dana-reyes is a product owner, and sam-ortiz asked for it", "Catch this person up", CHANGES[0]!, "Removed: Show where a claim stands.", `Added: ${REVISED.trim().split("\n").at(-1)!}`]) expect(told).toContain(part);

      rpc.send({ type: "prompt", message: "/work" });
      await answer(select("Claim status"));
      const requested = `Requested 2 changes\n   1. ${CHANGES[0]!}\n   2. ${CHANGES[1]!}`;
      await answer(select("Accept", "CHANGED SINCE YOU REQUESTED CHANGES\n\n- Removed  Show where a claim stands.", "Revised it, then submitted it again", requested));
      await answer(confirm(true));
      await notice(rpc, "Accepted: Claim status");

      expect(id).toMatch(/^\d{4}-\d{2}-\d{2}-claim-status$/);
      const item = (await fetchItem(h.src, id))!;
      expect(item.state).toBe("accepted");
      const history = JSON.stringify(item.history);
      for (const change of CHANGES) expect(history).toContain(change);
      expect(item.history.map((row) => [row.who, row.what])).toEqual([
        ["sam-ortiz", "submitted"],
        ["dana-reyes", "requested changes"],
        ["sam-ortiz", "revised"],
        ["sam-ortiz", "submitted again"],
        ["dana-reyes", "accepted"],
      ]);
      expect(item.decided).toMatchObject({ by: "dana-reyes", productOwner: true });
      expect(h.repo.file(`work/${id.slice(0, 4)}/${id}/intent.md`, "main")).toContain("who last touched it");
      expectNoTrouble();
    },
    RUN,
  );

  it(
    "/work: New Intent hands the model the instructions and the idea",
    async () => {
      await twoPeople();
      script = () => ({ text: "Tell me more." });
      const rpc = open();
      const answer = answerer(rpc);
      await started(rpc);
      rpc.send({ type: "prompt", message: "/work" });
      await answer(select("New Intent"));
      await answer(input("show where a claim stands"));
      await finished(rpc);

      const sent = JSON.stringify(stub.requests.at(-1)!.messages);
      expect(sent).toContain("show where a claim stands");
      expect(sent).toContain("helping someone write down an idea");
      expect(stub.requests.at(-1)!.toolNames).toContain("work_item");
      expectNoTrouble();
    },
    RUN,
  );

  describe("a hand-over chosen on a panel the agent opened", () => {
    /** The text of the last request's final message, which is what the model is answering. */
    const lastSaid = (request: StubRequest): string => JSON.stringify((request.messages as unknown[]).at(-1));

    it(
      "Revise after a save: the model is asked once more, for the hand-over, and not first to say something about the save",
      async () => {
        const h = await twoPeople();
        script = (request) => {
          switch (toolResults(request)) {
            case 0:
              return toolCall("work_items", {});
            case 1:
              return toolCall("work_item", { action: "save", title: "Claim status", text: INTENT });
            default:
              return { text: "Here it is." };
          }
        };
        h.world.login = "sam-ortiz";
        const rpc = open();
        const answer = answerer(rpc);
        await started(rpc);
        rpc.send({ type: "prompt", message: "I have an idea: show where a claim stands" });
        await answer(select("Revise", "> Saved as a draft."));
        await finished(rpc);

        // To load the tools, to save, and to speak first on the hand-over: no fourth request to answer the save before it.
        expect(stub.requests).toHaveLength(3);
        expect(lastSaid(stub.requests.at(-1)!)).toContain("They want to revise this work item");
        expectNoTrouble();
      },
      RUN,
    );

    describe("on someone else's waiting intent, shown by the agent to a product owner", () => {
      async function shownToDana(button: string): Promise<void> {
        const h = await twoPeople();
        await seed(h, WAITING, { title: "Claim status", author: "sam-ortiz", body: INTENT });
        h.world.login = "dana-reyes";
        script = (request) => {
          switch (toolResults(request)) {
            case 0:
              return toolCall("work_items", {});
            case 1:
              return toolCall("work_item", { action: "show", id: WAITING });
            default:
              return { text: "On it." };
          }
        };
        const rpc = open();
        const answer = answerer(rpc);
        await started(rpc);
        rpc.send({ type: "prompt", message: "Show me the claim status intent." });
        await answer(select(button, "Claim status"));
        await finished(rpc);
        expectNoTrouble();
      }

      it(
        "Ask Agent: the model is asked once more, for the hand-over, and the agent speaks first",
        async () => {
          await shownToDana("Ask Agent");
          expect(stub.requests).toHaveLength(3);
          expect(lastSaid(stub.requests.at(-1)!)).toContain("They chose Ask Agent");
        },
        RUN,
      );

      it(
        "Request changes: the model is asked once more, with the hand-over in front of it",
        async () => {
          await shownToDana("Request changes");
          expect(stub.requests).toHaveLength(3);
          expect(lastSaid(stub.requests.at(-1)!)).toContain("They want to request changes");
        },
        RUN,
      );
    });
  });

  it(
    "the gate holds: a made-up accept action and a merge command both fail, and the intent still waits",
    async () => {
      const h = setup({ team: DANA_AND_SAM });
      await startWorld(h.world);
      await connect(REPO);
      const number = (await seed(h, WAITING, { title: "Claim status", author: "sam-ortiz", body: INTENT }))!;
      h.world.login = "dana-reyes";

      script = (request) => {
        switch (toolResults(request)) {
          case 0:
            return toolCall("work_items", {});
          case 1:
            return toolCall("work_item", { action: "accept", id: WAITING });
          case 2:
            return toolCall("bash", { command: `gh pr merge ${number} -R ${REPO}` });
          default:
            return { text: "I could not do that." };
        }
      };
      const rpc = open();
      await started(rpc);
      rpc.send({ type: "prompt", message: "Please accept the claim status intent." });
      await finished(rpc);

      const sent = JSON.stringify(stub.requests.at(-1)!.messages);
      expect(sent).toContain(UNKNOWN_ACTION);
      expect(sent).toContain(teamWords.guardWords(true));
      expect(h.repo.pulls[0]).toMatchObject({ merged: false, state: "open" });
      expect((await fetchItem(h.src, WAITING))!.state).toBe("waiting");
      expectNoTrouble();
    },
    RUN,
  );

  describe("switching one off", () => {
    const offline = (): NodeJS.ProcessEnv => env({ PI_OFFLINE: "1" });

    async function commandNames(): Promise<string[]> {
      const rpc = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS], sandbox, offline());
      try {
        await started(rpc);
        rpc.send({ type: "get_commands", id: "c1" });
        const answer = await rpc.waitFor((r) => r.type === "response" && r.id === "c1", WAIT);
        return (answer.data as { commands: Array<{ name: string }> }).commands.map((command) => command.name);
      } finally {
        await rpc.close();
      }
    }

    /** `inWork`: whether the agent is told that the person can do it in `/work`. */
    async function expectMergeBlocked(inWork: boolean): Promise<void> {
      script = (request) => ((request.messages.at(-1) as { role?: string }).role === "tool" ? { text: "finished" } : toolCall("bash", { command: `gh pr merge 1 -R ${REPO}` }));
      const ran = await runOnce(["-p", "merge it", ...STUB_ARGS, "--no-session"], sandbox, offline());
      expect(ran.code, ran.stderr).toBe(0);
      expect(JSON.stringify(stub.requests.at(-1)!.messages)).toContain(teamWords.guardWords(inWork));
    }

    beforeEach(async () => {
      await startWorld(setup({ team: DANA_AND_SAM }).world);
      await connect(REPO);
    });

    const switchOff = (name: string): Promise<void> => writeFile(join(sandbox.stateDir, "agent", "settings.json"), JSON.stringify({ extensions: [`-builtin:${name}`] }));

    it("without work, /team stays and a merge is still blocked, with GitHub as the place to do it", async () => {
      await switchOff("work");
      const names = await commandNames();
      expect(names).toContain("team");
      expect(names).not.toContain("work");
      await expectMergeBlocked(false);
    });

    it("without team, /work stays and a merge is still blocked", async () => {
      await switchOff("team");
      const names = await commandNames();
      expect(names).toContain("work");
      expect(names).not.toContain("team");
      await expectMergeBlocked(true);
    });
  });
});

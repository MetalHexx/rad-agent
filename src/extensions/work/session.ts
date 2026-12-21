import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { FetchLike, GitHubSource } from "../../github/client.js";
import type { RunCommand } from "../../github/run.js";
import { connectTeam, type ConnectOutcome, type Dialogs } from "../../team/connect.js";
import { loadTeamSettings, readSeen, writeSeen, type Seen } from "../../team/settings.js";
import { withGitHub, type Failure, type SharedEnv, type TeamNow } from "../../team/shared.js";
import type { TextKit } from "../../tui-components/panel/index.js";
import type { ItemDetail } from "../../work/item.js";
import type { HandedOver } from "../../work/state.js";
import { NOT_CONNECTED } from "../../work/words.js";

/** What the person hands to the agent, and what the agent prepares for the person. */
export interface AgentSide {
  start(idea: string, ctx: ExtensionContext): Promise<void>;
  handOver(what: HandedOver, item: ItemDetail, ctx: ExtensionContext): Promise<void>;
  brief(item: ItemDetail, ctx: ExtensionContext, signal: AbortSignal): Promise<string[] | undefined>;
}

/** What `/work` and the agent's tool share for one session of the extension. */
export interface WorkSession {
  /** The connected repo, read from the team settings each time. */
  repo(): string | undefined;
  shared(): SharedEnv | undefined;
  /** What the last look at the connected repo said: only for wording, since it can be a session out of date. */
  seen(): Seen | undefined;
  /** Connects a team repo through the person's dialogs when nothing is connected. */
  ensureConnected(ui: Dialogs): Promise<ConnectOutcome>;
  /** Item id to the blob of the text the agent was last given: about the agent, not the screen, so opening an item never sets it. */
  read: Map<string, string>;
  textKit: (o: { colour: boolean }) => Promise<TextKit | undefined>;
  env: NodeJS.ProcessEnv;
  run?: RunCommand;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Remembers who the person is and their role after a successful look at the shared repo. */
  remember(team: TeamNow): void;
  /** Set by the agent's side; without it nothing is handed to the agent. */
  agent?: AgentSide;
}

export interface WorkSessionOptions {
  /** The team extension's folder: the connected repo and `seen.json` live there. */
  teamDir: string;
  productName: string;
  env: NodeJS.ProcessEnv;
  githubApi: string;
  textKit: WorkSession["textKit"];
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  fetch?: FetchLike;
  run?: RunCommand;
}

export function createWorkSession(o: WorkSessionOptions): WorkSession {
  const shared = (repo: string): SharedEnv => ({
    env: o.env,
    repo,
    apiBase: o.githubApi,
    now: o.now,
    sleep: o.sleep,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    ...(o.run ? { run: o.run } : {}),
  });
  const repo = (): string | undefined => loadTeamSettings(o.teamDir).repo;
  return {
    repo,
    shared() {
      const connected = repo();
      return connected === undefined ? undefined : shared(connected);
    },
    seen() {
      const connected = repo();
      return connected === undefined ? undefined : readSeen(o.teamDir, connected);
    },
    async ensureConnected(ui) {
      const connected = repo();
      if (connected !== undefined) return { kind: "connected", repo: connected };
      return connectTeam(ui, {
        env: o.env,
        apiBase: o.githubApi,
        now: o.now,
        sleep: o.sleep,
        dir: o.teamDir,
        productName: o.productName,
        ...(o.fetch ? { fetch: o.fetch } : {}),
        ...(o.run ? { run: o.run } : {}),
      });
    },
    read: new Map(),
    textKit: o.textKit,
    env: o.env,
    ...(o.run ? { run: o.run } : {}),
    sleep: o.sleep,
    now: o.now,
    remember: (team) => writeSeen(o.teamDir, { repo: team.repo, login: team.login, productOwner: team.productOwner, mainBranch: team.mainBranch }),
  };
}

/** A call on the connected repo, with a sign-in borrowed for it. With no team connected, or when it fails, the answer is words. */
export async function onTeamRepo<T>(session: WorkSession, doing: string, fn: (src: GitHubSource) => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
  const shared = session.shared();
  if (shared === undefined) return { ok: false, text: NOT_CONNECTED };
  return withGitHub(shared, doing, fn);
}

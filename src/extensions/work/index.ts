import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { FetchLike } from "../../github/client.js";
import type { RunCommand } from "../../github/run.js";
import type { Product } from "../../product.js";
import { builtinDir } from "../../settings/index.js";
import { TEAM } from "../../team/settings.js";
import { withGitHub } from "../../team/shared.js";
import type { TextKit } from "../../tui-components/panel/index.js";
import { isOn } from "../../update/notice.js";
import { fetchBoard } from "../../work/board.js";
import { boardNotice } from "../../work/words.js";
import { say } from "../dialogs.js";
import { registerTeamGuard } from "../team/index.js";
import { REPO_REGISTRY } from "../../registry/settings.js";
import { createAgentSide } from "./agent.js";
import { registerWorkCommand } from "./command.js";
import { createWorkSession, type WorkSession } from "./session.js";
import { registerWorkTools } from "./tools.js";

export interface WorkExtensionOptions {
  product: Product;
  stateDir: string;
  /** `process.env` itself, not a copy: credentials, git and `PI_OFFLINE` are read at each use. */
  env: NodeJS.ProcessEnv;
  /** `githubApiBaseUrl(process.env)`. */
  githubApi: string;
  /** pi's drawing, built when a panel opens; undefined when it can't be loaded. */
  textKit: () => Promise<TextKit | undefined>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  fetch?: FetchLike;
  run?: RunCommand;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The `work` built-in: for the person who decides, one line in a new chat when something needs them and `/work` to see
 * what is waiting and to read an intent and accept, decline or submit it; for the agent, a small always-on tool that
 * loads the rest when someone starts, finds or opens work items. It reads the connected repo
 * from the team's settings and registers the same guard as `team`, so each protects the shared repo on its own.
 */
export function createWorkExtension(o: WorkExtensionOptions): ExtensionFactory {
  return (pi) => {
    const teamDir = builtinDir(o.stateDir, TEAM);
    const session = createWorkSession({
      teamDir,
      productName: o.product.name,
      env: o.env,
      githubApi: o.githubApi,
      textKit: o.textKit,
      now: o.now ?? (() => new Date()),
      sleep: o.sleep ?? defaultSleep,
      ...(o.fetch ? { fetch: o.fetch } : {}),
      ...(o.run ? { run: o.run } : {}),
    });
    const options = { workDir: builtinDir(o.stateDir, "work"), registryDir: builtinDir(o.stateDir, REPO_REGISTRY) };
    const tools = registerWorkTools(pi, session, options);
    session.agent = createAgentSide(pi, session, { ...options, turnOn: tools.turnOn });
    registerWorkCommand(pi, session);
    registerTeamGuard(pi, teamDir);

    let shutDown = false;
    let epoch = 0;

    pi.on("session_shutdown", () => {
      shutDown = true;
    });

    pi.on("session_start", (event, ctx) => {
      shutDown = false;
      epoch += 1;
      try {
        const withUI = ctx.mode === "tui" || ctx.mode === "rpc";
        // A reload, or going back to an older chat, would only say it again.
        const fresh = event.reason === "startup" || event.reason === "new";
        // pi sets PI_OFFLINE after the factories are built, so it is read here and not when the factory runs.
        if (!fresh || !withUI || session.repo() === undefined || isOn(o.env["PI_OFFLINE"])) return;
        checkBoard(session, ctx, epoch);
      } catch {}
    });

    /**
     * Never awaited by a handler and never throws: an error in a promise callback reaches pi's fatal
     * `uncaughtException` handler, and a stale `ctx` throws once `/new` or `/reload` has replaced this session.
     * Says nothing when nothing waits, when GitHub fails, or when the session it started in is over.
     */
    function checkBoard(work: WorkSession, ctx: ExtensionContext, startedIn: number): void {
      setImmediate(() => {
        void (async () => {
          try {
            const shared = work.shared();
            if (shared === undefined) return;
            const looked = await withGitHub(shared, "look at the work", (src) => fetchBoard(src, { drafts: false }));
            if (!looked.ok) return;
            work.remember(looked.value.team);
            if (shutDown || startedIn !== epoch) return;
            const notice = boardNotice(looked.value);
            if (notice !== undefined) say(ctx, notice);
          } catch {}
        })();
      });
    }
  };
}

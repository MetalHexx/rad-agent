import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Product } from "../../product.js";
import { awarenessSection } from "../../registry/awareness.js";
import { readBindings } from "../../registry/bindings.js";
import { borrowGitHubToken } from "../../registry/credentials.js";
import type { FetchLike } from "../../registry/github.js";
import { draftFromFolder } from "../../registry/draft.js";
import { clashNotice, damagedCopyNotice, personalUnreadableNotice, refreshNotice, settingsNotice, type Notice } from "../../registry/notices.js";
import { EMPTY_PERSONAL, readPersonal } from "../../registry/personal.js";
import { findStanding } from "../../registry/recognize.js";
import { refreshRegistry } from "../../registry/refresh.js";
import type { RunCommand } from "../../registry/run.js";
import { loadRepoRegistrySettings, REPO_REGISTRY, repoRegistrySettingsSpec } from "../../registry/settings.js";
import { readCopy, readSyncState, registryFiles } from "../../registry/store.js";
import { builtinDir, ensureSchemaCopy, settingsSchema } from "../../settings/index.js";
import { isOn } from "../../update/notice.js";
import { registerRepoRegistryCommand } from "./command.js";
import { applyRefresh, copyDateOf, createRegistrySession, nearDomains, rebuildIndex, type RegistrySession } from "./session.js";
import { createSharedPort } from "./shared.js";
import { createBindTool, createQueryTools, createWriteTool } from "./tools.js";

export interface RepoRegistryExtensionOptions {
  product: Product;
  stateDir: string;
  /** `process.env` itself, not a copy: credentials, git and `PI_OFFLINE` are read at session start. */
  env: NodeJS.ProcessEnv;
  /** `githubApiBaseUrl(process.env)`. */
  githubApi: string;
  now?: () => Date;
  fetch?: FetchLike;
  run?: RunCommand;
}

/**
 * The `repo-registry` built-in: tells the agent where it stands in the person's repo registry and answers its
 * questions. Settings are read once at load, which also decides the tool set; the copy, bindings, standing and the
 * system prompt section are rebuilt at every session start. A background refresh updates the copy the tools read
 * but never the section, so the prompt stays identical for the whole session.
 */
export function createRepoRegistryExtension(o: RepoRegistryExtensionOptions): ExtensionFactory {
  const now = o.now ?? (() => new Date());

  return (pi) => {
    const dir = builtinDir(o.stateDir, REPO_REGISTRY);
    const { settings, problems } = loadRepoRegistrySettings(dir);
    const schemaProblem = ensureSchemaCopy(dir, settingsSchema(`${o.product.name} repo registry settings`, repoRegistrySettingsSpec));
    if (schemaProblem !== undefined) problems.push(schemaProblem);

    const session = createRegistrySession(settings, registryFiles(dir));
    // The tool set is fixed at load, so a registry the command connects later takes effect only after a reload.
    const connected = settings.registry !== undefined;
    if (connected) {
      for (const tool of createQueryTools(session)) pi.registerTool(tool);
      pi.registerTool(createBindTool(session, { env: o.env, now, ...(o.run ? { run: o.run } : {}) }));
      const port = createSharedPort(session, {
        env: o.env,
        githubApi: o.githubApi,
        now,
        ...(o.fetch ? { fetch: o.fetch } : {}),
        ...(o.run ? { run: o.run } : {}),
      });
      session.sharedPort = port;
      pi.registerTool(createWriteTool(session, port, { now }));
    }
    registerRepoRegistryCommand(pi, {
      product: o.product,
      session,
      env: o.env,
      githubApi: o.githubApi,
      now,
      ...(o.fetch ? { fetch: o.fetch } : {}),
      ...(o.run ? { run: o.run } : {}),
    });

    let shutDown = false;
    let epoch = 0;

    pi.on("session_shutdown", () => {
      shutDown = true;
    });

    pi.on("session_start", (event, ctx) => {
      shutDown = false;
      epoch += 1;
      try {
        const startup = event.reason === "startup";
        const withUI = ctx.mode === "tui" || ctx.mode === "rpc";
        const notify = (notice: Notice | undefined): void => {
          if (!notice || !startup || !withUI) return;
          try {
            ctx.ui.notify(notice.text, notice.level);
          } catch {}
        };

        notify(settingsNotice(problems));
        if (!connected) return;

        buildSession(o, session, ctx, notify);

        if (startup && withUI && !isOn(o.env["PI_OFFLINE"])) startRefresh(ctx, epoch);
      } catch {}
    });

    pi.on("before_agent_start", (event) => {
      try {
        const { sections } = session;
        if (session.section === undefined && sections) {
          session.section = event.systemPromptOptions.customPrompt ? sections.withHabits : sections.plain;
        }
        if (session.section !== undefined) event.systemPromptOptions.sections["repo_registry"] = session.section;
      } catch {}
    });

    /**
     * Never awaited by a handler and never throws: an error in a timer or promise callback reaches pi's fatal
     * `uncaughtException` handler, and a stale `ctx` throws once `/new` or `/reload` has replaced this session.
     */
    function startRefresh(ctx: ExtensionContext, startedIn: number): void {
      setImmediate(() => {
        void (async () => {
          try {
            const token = await borrowGitHubToken(o.env, o.run);
            const outcome = await refreshRegistry({
              files: session.files,
              source: { apiBase: o.githubApi, repo: settings.registry!, ...(token ? { token } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) },
              now: now(),
            });
            const clashes = applyRefresh(session, outcome, now());
            if (shutDown || startedIn !== epoch) return;
            const notice = refreshNotice(outcome, {
              mode: settings.syncSuccessNotice,
              nearDomains: nearDomains(session),
              productName: o.product.name,
              ...(session.freshness ? { copyDate: session.freshness.copyDate } : {}),
            });
            if (notice) ctx.ui.notify(notice.text, notice.level);
            const clash = clashNotice(clashes);
            if (clash) ctx.ui.notify(clash.text, clash.level);
          } catch {}
        })();
      });
    }
  };
}

/**
 * Reads the copy, the personal entries, bindings and standing from disk and builds both section variants from one
 * index snapshot. An unreadable personal file is reported and read as empty; it never hides the shared registry.
 */
function buildSession(
  o: RepoRegistryExtensionOptions,
  session: RegistrySession,
  ctx: ExtensionContext,
  notify: (notice: Notice | undefined) => void,
): void {
  delete session.shared;
  delete session.index;
  delete session.standing;
  delete session.offerIdentity;
  delete session.personalProblem;
  delete session.unavailable;
  delete session.freshness;
  delete session.sections;
  delete session.section;
  session.clashes = [];
  session.personal = EMPTY_PERSONAL;
  session.offered = false;

  const copy = readCopy(session.files);
  if (copy.kind === "ok") {
    session.shared = copy.registry;
  } else if (copy.kind === "bad") {
    session.unavailable = "the local copy is damaged";
    notify(
      copy.tooNew === undefined
        ? damagedCopyNotice()
        : refreshNotice(
            { kind: "failed", problem: "too-new", schemaVersion: copy.tooNew, detail: "" },
            { mode: session.settings.syncSuccessNotice, nearDomains: new Set(), productName: o.product.name },
          ),
    );
  } else {
    session.unavailable = "no copy yet";
  }

  const personal = readPersonal(session.files.personal);
  if (personal.ok) {
    session.personal = personal.entries;
  } else {
    session.personalProblem = personal.problem;
    notify(personalUnreadableNotice());
  }
  notify(clashNotice(rebuildIndex(session)));

  const index = session.index;
  if (index) {
    const failed = readSyncState(session.files).lastRefresh?.ok === false;
    session.freshness = { kind: failed ? "refresh-failed" : "current", copyDate: copyDateOf(index) };
  }

  const bindings = readBindings(session.files.local);
  if (bindings.ok) {
    session.bindings = bindings.file;
  } else {
    session.bindings = { bindings: {} };
    notify({ level: "error", text: "Repo registry bindings could not be read; treating them as empty." });
  }

  if (index) {
    const standing = findStanding(index, ctx.cwd, session.bindings);
    session.standing = standing;
    if (standing.kind === "unregistered") {
      const draft = draftFromFolder(ctx.cwd, index);
      if (draft.ok) session.offerIdentity = draft.facts.github.toLowerCase();
    }
    const limit = session.settings.domainSiblingLimit;
    session.sections = {
      plain: awarenessSection(index, standing, { siblingLimit: limit, includeHabits: false }),
      withHabits: awarenessSection(index, standing, { siblingLimit: limit, includeHabits: true }),
    };
  }
}

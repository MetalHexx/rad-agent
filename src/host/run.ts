import { existsSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { join } from "node:path";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { createBrandingExtension } from "../extensions/branding/index.js";
import { createRepoRegistryExtension } from "../extensions/repo-registry/index.js";
import { createTeamExtension } from "../extensions/team/index.js";
import { createWorkExtension } from "../extensions/work/index.js";
import { createWelcomeExtension } from "../extensions/welcome/index.js";
import { findInstallRoot, findRunningBuild, installLayout } from "../layout.js";
import { PRODUCT, githubApiBaseUrl, releasesBaseUrl, resolveStateDir } from "../product.js";
import { REPO_REGISTRY } from "../registry/settings.js";
import { TEAM } from "../team/settings.js";
import { createUpdateNoticeExtension, isOn } from "../update/notice.js";
import { VERSION } from "../version.js";
import { WORK } from "../work/words.js";
import { routeArgs } from "./args.js";
import { applyEnvironmentPlan, planPiEnvironment } from "./environment.js";
import { findGitBash, readShellPathSetting } from "./git-bash.js";
import { createLaunchNoticesExtension } from "./launch-notices.js";
import { desiredNpmCommand, desiredShellPath, tryEnsureManagedSetting } from "./managed-settings.js";
import { loadPi, type PiRuntime } from "./pi-runtime.js";

/**
 * Starts pi's full CLI in-process as this product. Environment, process title and managed settings
 * are always settled before pi is loaded, so pi never acts on a personal `~/.pi/agent`. That holds for
 * every route, including `update`: its package half is handed to pi only after the environment is applied.
 */
export async function run(argv: string[]): Promise<void> {
  enableCompileCache?.();

  const platform = process.platform;
  const stateDir = resolveStateDir(process.env);
  const build = findRunningBuild();
  const installRoot = build ? findInstallRoot(build) : undefined;
  const gitDir = installRoot ? installLayout.gitDir(installRoot) : undefined;
  const gitCmdDir = platform === "win32" && gitDir && existsSync(join(gitDir, "cmd")) ? join(gitDir, "cmd") : undefined;

  applyEnvironmentPlan(planPiEnvironment({ env: process.env, stateDir, platform, build, gitCmdDir }));

  process.title = PRODUCT.command;
  process.emitWarning = () => {};

  const agentDir = join(stateDir, "agent");
  const settingsFile = join(agentDir, "settings.json");
  const hostDir = join(stateDir, "host");

  if (build) {
    const manage = (key: "npmCommand" | "shellPath", desired: string[] | string | undefined): void => {
      // Never fatal, but not silent: a settings file that cannot be written is worth one line.
      tryEnsureManagedSetting({ agentDir, hostDir, key, desired }, (line) =>
        process.stderr.write(`${PRODUCT.command}: ${line}\n`),
      );
    };
    manage("npmCommand", desiredNpmCommand(build, platform));
    if (platform === "win32") manage("shellPath", desiredShellPath({ installRoot, platform, env: process.env }));
  }

  const route = routeArgs(argv);

  if (route.kind === "update-help") {
    const { updateHelpText } = await import("../update/command.js");
    if (route.error) {
      process.stderr.write(`${route.error}\n\n${updateHelpText()}`);
      process.exitCode = 1;
    } else {
      process.stdout.write(updateHelpText());
    }
    return;
  }

  const extensionFactories = (pi: PiRuntime): InlineExtension[] => [
    {
      name: "branding",
      builtin: true,
      factory: createBrandingExtension({ product: PRODUCT, version: VERSION, piVersion: pi.version }),
    },
    { name: "welcome", builtin: true, factory: createWelcomeExtension({ product: PRODUCT }) },
    {
      name: REPO_REGISTRY,
      builtin: true,
      factory: createRepoRegistryExtension({
        product: PRODUCT,
        stateDir,
        env: process.env,
        githubApi: githubApiBaseUrl(process.env),
      }),
    },
    {
      name: TEAM,
      builtin: true,
      factory: createTeamExtension({
        product: PRODUCT,
        stateDir,
        env: process.env,
        githubApi: githubApiBaseUrl(process.env),
      }),
    },
    {
      name: WORK,
      builtin: true,
      factory: createWorkExtension({
        product: PRODUCT,
        stateDir,
        env: process.env,
        githubApi: githubApiBaseUrl(process.env),
        textKit: (o) => pi.textKit(o),
      }),
    },
    {
      name: `${PRODUCT.command}-notices`,
      hidden: true,
      factory: createLaunchNoticesExtension({
        product: PRODUCT,
        platform,
        gitBash: () =>
          findGitBash({ env: process.env, installRoot, shellPathSetting: readShellPathSetting(settingsFile) }),
        stderr: (line) => process.stderr.write(`${line}\n`),
      }),
    },
    ...(build
      ? [
          {
            name: `${PRODUCT.command}-updates`,
            hidden: true,
            factory: createUpdateNoticeExtension({
              product: PRODUCT,
              currentVersion: VERSION,
              hostDir,
              baseUrl: releasesBaseUrl(process.env),
              offline: isOn(process.env["PI_OFFLINE"]),
              env: process.env,
            }),
          },
        ]
      : []),
  ];

  if (route.kind === "self-update") {
    // A forced reinstall of the running version renames its folder aside, so pi must be loaded from the
    // original paths before the update touches the install.
    const pi = route.thenPi ? await loadPi() : undefined;
    const { runUpdateCommand } = await import("../update/command.js");
    const code = await runUpdateCommand(route, {
      build,
      installRoot,
      agentDir: process.env["PI_CODING_AGENT_DIR"] ?? agentDir,
      env: process.env,
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    });
    if (code !== 0 || !pi || !route.thenPi) {
      process.exitCode = code;
      return;
    }
    await pi.main(route.thenPi, { extensionFactories: extensionFactories(pi) });
    return;
  }

  const pi = await loadPi();
  await pi.main(route.args, { extensionFactories: extensionFactories(pi) });
}

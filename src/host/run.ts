import { existsSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { join } from "node:path";
import { createRadAgentExtension } from "../extension/index.js";
import { findInstallRoot, findRunningBuild, installLayout } from "../layout.js";
import { PRODUCT, resolveStateDir } from "../product.js";
import { VERSION } from "../version.js";
import { applyEnvironmentPlan, planPiEnvironment } from "./environment.js";
import { findGitBash, readShellPathSetting } from "./git-bash.js";
import { createLaunchNoticesExtension } from "./launch-notices.js";
import { desiredNpmCommand, desiredShellPath, ensureManagedSetting } from "./managed-settings.js";
import { loadPi } from "./pi-runtime.js";

/**
 * Starts pi's full CLI in-process as this product. Environment, process title and managed settings
 * are always settled before pi is loaded, so pi never acts on a personal `~/.pi/agent`.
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

  if (build) {
    const hostDir = join(stateDir, "host");
    const manage = (key: "npmCommand" | "shellPath", desired: string[] | string | undefined): void => {
      try {
        ensureManagedSetting({ agentDir, hostDir, key, desired });
      } catch {}
    };
    manage("npmCommand", desiredNpmCommand(build, platform));
    if (platform === "win32") manage("shellPath", desiredShellPath({ installRoot, platform, env: process.env }));
  }

  const pi = await loadPi();

  await pi.main(argv, {
    extensionFactories: [
      {
        name: PRODUCT.command,
        builtin: true,
        factory: createRadAgentExtension({ product: PRODUCT, version: VERSION, piVersion: pi.version, stateDir }),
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
    ],
  });
}

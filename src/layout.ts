import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT } from "./product.js";

export type TargetId =
  | "linux-x64"
  | "linux-arm64"
  | "darwin-x64"
  | "darwin-arm64"
  | "windows-x64"
  | "windows-arm64";

export const TARGETS: readonly TargetId[] = [
  "linux-x64",
  "linux-arm64",
  "darwin-x64",
  "darwin-arm64",
  "windows-x64",
  "windows-arm64",
];

/** Contents of `build.json`, written into the root of every self-contained build. */
export interface BuildInfo {
  name: string;
  command: string;
  version: string;
  pi: string;
  node: string;
  /** Versions of the bundled command-line tools, e.g. `{ rg: "16.0.0", fd: "10.5.2" }`. */
  tools?: Record<string, string>;
  target: TargetId;
  commit: string;
}

export interface RunningBuild {
  root: string;
  info: BuildInfo;
}

/** The build target for a platform and CPU architecture, or undefined when unsupported. */
export function currentTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): TargetId | undefined {
  const os = platform === "win32" ? "windows" : platform === "linux" || platform === "darwin" ? platform : undefined;
  if (!os || (arch !== "x64" && arch !== "arm64")) return undefined;
  return `${os}-${arch}`;
}

export function assetFileName(target: TargetId): string {
  return target.startsWith("windows-")
    ? `${PRODUCT.command}-${target}.zip`
    : `${PRODUCT.command}-${target}.tar.gz`;
}

/**
 * Locates the self-contained build this code is running from: the directory holding
 * `build.json`, two levels above `dist/` (which lives at `<root>/app/dist`).
 */
export function findRunningBuild(moduleUrl: string = import.meta.url): RunningBuild | undefined {
  try {
    const distDir = dirname(fileURLToPath(moduleUrl));
    const root = dirname(dirname(distDir));
    const file = join(root, "build.json");
    if (!existsSync(file)) return undefined;
    const info = JSON.parse(readFileSync(file, "utf8")) as BuildInfo;
    return { root, info };
  } catch {
    return undefined;
  }
}

/** The install root when the build sits at `<installRoot>/versions/<version>` and `<installRoot>/current` exists. */
export function findInstallRoot(build: RunningBuild): string | undefined {
  const versionsDir = dirname(build.root);
  if (basename(versionsDir) !== "versions") return undefined;
  const installRoot = dirname(versionsDir);
  return existsSync(installLayout.currentFile(installRoot)) ? installRoot : undefined;
}

const pathFor = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

export const buildLayout = {
  launcher: (root: string, platform: NodeJS.Platform): string =>
    platform === "win32"
      ? win32.join(root, "bin", `${PRODUCT.command}.cmd`)
      : pathFor(platform).join(root, "bin", PRODUCT.command),
  npm: (root: string, platform: NodeJS.Platform): string =>
    platform === "win32" ? win32.join(root, "node", "npm.cmd") : pathFor(platform).join(root, "bin", "npm"),
  nodeBinDir: (root: string, platform: NodeJS.Platform): string =>
    platform === "win32" ? win32.join(root, "node") : pathFor(platform).join(root, "node", "bin"),
  /** The bundled `rg` and `fd`. The host puts this folder on PATH, so pi finds them and never downloads its own. */
  toolsDir: (root: string, platform: NodeJS.Platform): string => pathFor(platform).join(root, "tools"),
  appDir: (root: string): string => join(root, "app"),
};

export const installLayout = {
  versionsDir: (installRoot: string): string => join(installRoot, "versions"),
  versionDir: (installRoot: string, v: string): string => join(installRoot, "versions", v),
  currentFile: (installRoot: string): string => join(installRoot, "current"),
  gitDir: (installRoot: string): string => join(installRoot, "git"),
  tmpDir: (installRoot: string): string => join(installRoot, ".tmp"),
  lockFile: (installRoot: string): string => join(installRoot, ".lock"),
};

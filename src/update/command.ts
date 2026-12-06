import { join } from "node:path";
import type { RunningBuild } from "../layout.js";
import { PRODUCT, releasesBaseUrl, type Product } from "../product.js";
import { InvalidBuildError, LockHeldError, NoBuildForTargetError, applyUpdate } from "./apply.js";
import { ChecksumMismatchError, applyHttpProxySetting, proxyAwareFetch } from "./download.js";
import { InvalidManifestError, NetworkError, ReleaseNotFoundError } from "./release-source.js";

export interface UpdateContext {
  /** The running build; absent in a development checkout. */
  build?: RunningBuild;
  /** The install root, when the build sits in an installer-made layout. */
  installRoot?: string;
  /** The folder holding pi's `settings.json`, where the proxy setting is read from. */
  agentDir: string;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** The text `update --help` prints, listing both the self-update and the package forms. */
export function updateHelpText(product: Product = PRODUCT): string {
  const c = product.command;
  return `${product.name} update

Usage:
  ${c} update [version] [--force]
  ${c} update [source|self|pi] [--self|--extensions|--models|--all] [--extension <source>] [--approve|--no-approve]

Update ${product.name}:
  ${c} update                 Update ${product.name} to the latest release
  ${c} update <version>       Install that version (older versions roll back), for example: ${c} update 0.1.0
  ${c} update --force         Reinstall the version you already have

Update packages and models:
  ${c} update --all           Update ${product.name} and all installed packages
  ${c} update --extensions    Update installed packages only
  ${c} update <source>        Update one package
  ${c} update --models        Refresh model catalogs only
`;
}

/** The installer one-liner for this OS, shown when this copy cannot update itself. */
function installerOneLiner(baseUrl: string): string {
  return process.platform === "win32"
    ? `irm ${baseUrl}/latest/download/install.ps1 | iex`
    : `curl -fsSL ${baseUrl}/latest/download/install.sh | sh`;
}

const PERMISSION_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

function describeFailure(error: unknown, route: { version?: string }, installRoot: string): string {
  if (error instanceof ChecksumMismatchError) {
    return `the download didn't match its published checksum; nothing changed. Run the update again. If it fails again, report it at https://github.com/${PRODUCT.repository}/issues.`;
  }
  if (error instanceof InvalidManifestError) return `${error.message} (${error.url}); nothing changed.`;
  if (error instanceof ReleaseNotFoundError) {
    return route.version
      ? `version ${route.version} was not found (${error.url}); check the version number. Nothing changed.`
      : `no release was found at ${error.url}. Nothing changed.`;
  }
  if (error instanceof NetworkError) {
    const host = URL.canParse(error.url) ? new URL(error.url).host : error.url;
    return `couldn't reach ${host}; check your connection and retry (behind a proxy, set HTTPS_PROXY). Nothing changed.`;
  }
  if (error instanceof LockHeldError) {
    return `another update is running. If none is, delete ${error.lockFile} and retry.`;
  }
  if (error instanceof NoBuildForTargetError || error instanceof InvalidBuildError) return `${error.message}. Nothing changed.`;
  const fsError = error as NodeJS.ErrnoException;
  if (typeof fsError?.code === "string" && PERMISSION_CODES.has(fsError.code)) {
    return `can't write to ${fsError.path ?? installRoot}; check that you can change files in ${installRoot}. Nothing changed.`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * `<command> update [version] [--force]`: switches the installed build to a newer or older release.
 * Returns the process exit code.
 */
export async function runUpdateCommand(
  route: { version?: string; force: boolean },
  ctx: UpdateContext,
): Promise<number> {
  const { build, installRoot, agentDir, env, out, err } = ctx;
  const baseUrl = releasesBaseUrl(env);
  if (!build || !installRoot) {
    err(`This copy of ${PRODUCT.name} wasn't installed by the installer, so it can't update itself.`);
    err(`Reinstall with: ${installerOneLiner(baseUrl)}`);
    return 1;
  }

  applyHttpProxySetting(join(agentDir, "settings.json"), env);

  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort();
  process.once("SIGINT", onInterrupt);
  try {
    const result = await applyUpdate({
      installRoot,
      target: build.info.target,
      currentVersion: build.info.version,
      requested: route.version,
      force: route.force,
      baseUrl,
      log: out,
      signal: controller.signal,
      fetchImpl: await proxyAwareFetch(),
    });
    if (result.changed) {
      out(
        result.from === result.to
          ? `Reinstalled ${PRODUCT.name} ${result.to}. Restart ${PRODUCT.name} to use it.`
          : `Updated ${PRODUCT.name} ${result.from} → ${result.to} (pi ${build.info.pi} → ${result.piTo}). Restart ${PRODUCT.name} to use it.`,
      );
    }
    return 0;
  } catch (error) {
    if (controller.signal.aborted) {
      err("Cancelled. Nothing changed.");
      return 130;
    }
    err(`Error: ${describeFailure(error, route, installRoot)}`);
    return 1;
  } finally {
    process.off("SIGINT", onInterrupt);
  }
}

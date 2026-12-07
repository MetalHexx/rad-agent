import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./rad-agent-process.js";
import type { TargetId } from "../../src/layout.js";

interface Manifest {
  assets: Partial<Record<TargetId, { file: string; sha256: string }>>;
  [key: string]: unknown;
}

function tar(args: string[]): void {
  const command = process.platform === "win32" ? join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`tar ${args.join(" ")} failed: ${result.stderr || result.error?.message}`);
}

async function rewriteVersion(file: string, version: string): Promise<void> {
  const json = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  json["version"] = version;
  await writeFile(file, `${JSON.stringify(json, null, 2)}\n`);
}

/**
 * Builds a release folder for an older `version` (for example `<V>-e2e.1`, lower than `<V>` by semver) out of the
 * candidate release in `releaseDir`: the archive for `target` is unpacked, its version rewritten in `build.json`
 * and `app/package.json`, and repacked in the same format with its own `SHA256SUMS`, `release.json` and the
 * checked-in installers. Returns the new release folder; the caller removes it.
 */
export async function synthesizePreviousRelease(releaseDir: string, target: TargetId, version: string): Promise<string> {
  const candidate = JSON.parse(await readFile(join(releaseDir, "release.json"), "utf8")) as Manifest;
  const asset = candidate.assets[target];
  if (!asset) throw new Error(`the candidate release has no ${target} asset`);

  const dir = await mkdtemp(join(tmpdir(), "rad-agent-previous-release-"));
  const work = await mkdtemp(join(tmpdir(), "rad-agent-previous-build-"));
  try {
    const windows = target.startsWith("windows-");
    tar(windows ? ["-xf", join(releaseDir, asset.file), "-C", work] : ["-xzf", join(releaseDir, asset.file), "-C", work]);
    await rewriteVersion(join(work, "build.json"), version);
    await rewriteVersion(join(work, "app", "package.json"), version);

    const archive = join(dir, asset.file);
    tar(windows ? ["-a", "-cf", archive, "-C", work, "."] : ["-czf", archive, "-C", work, "."]);
    const sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");

    await writeFile(join(dir, "SHA256SUMS"), `${sha256}  ${asset.file}\n`);
    const manifest: Manifest = { ...candidate, version, assets: { [target]: { file: asset.file, sha256 } } };
    await writeFile(join(dir, "release.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    for (const installer of ["install.sh", "install.ps1"]) await copyFile(join(REPO_ROOT, installer), join(dir, installer));
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

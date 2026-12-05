import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HttpStatusError, InvalidManifestError, ReleaseNotFoundError, fetchManifest } from "./release-source.js";
import { isNewerVersion } from "./version.js";

export interface UpdateCheckState {
  checkedAt: string;
  latest?: { version: string; pi: string };
}

/** 20 hours: "about once a day" without the check drifting later each day. */
export const CHECK_INTERVAL_MS: number = 20 * 60 * 60 * 1000;

const CHECK_TIMEOUT_MS = 5000;

export const updateCheckFile = (hostDir: string): string => join(hostDir, "update-check.json");

/** The cached check result; a missing or unreadable file means no state. */
export function readUpdateCheckState(hostDir: string): UpdateCheckState | undefined {
  try {
    const parsed = JSON.parse(readFileSync(updateCheckFile(hostDir), "utf8")) as Partial<UpdateCheckState> | null;
    if (typeof parsed?.checkedAt !== "string" || Number.isNaN(Date.parse(parsed.checkedAt))) return undefined;
    const latest = parsed.latest;
    if (latest && typeof latest.version === "string" && typeof latest.pi === "string") {
      return { checkedAt: parsed.checkedAt, latest: { version: latest.version, pi: latest.pi } };
    }
    return { checkedAt: parsed.checkedAt };
  } catch {
    return undefined;
  }
}

export function isCheckDue(state: UpdateCheckState | undefined, now: Date): boolean {
  if (!state) return true;
  const age = now.getTime() - Date.parse(state.checkedAt);
  return age >= CHECK_INTERVAL_MS || age < 0;
}

/** The cached latest release when it is newer than `currentVersion`. */
export function newerThanCurrent(
  state: UpdateCheckState | undefined,
  currentVersion: string,
): { version: string; pi: string } | undefined {
  return state?.latest && isNewerVersion(state.latest.version, currentVersion) ? state.latest : undefined;
}

function writeStateAtomic(hostDir: string, state: UpdateCheckState): void {
  mkdirSync(hostDir, { recursive: true });
  const file = updateCheckFile(hostDir);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Looks for a release newer than `currentVersion`. A cached answer younger than `CHECK_INTERVAL_MS` is used
 * as is; otherwise the latest manifest is fetched (5 s timeout) and the result cached. A connection failure is
 * not recorded, so the next launch tries again. A server that answers with an error or no usable manifest is
 * recorded as checked (keeping the earlier answer), so a broken release is not asked about at every launch.
 * Never throws: an unreachable server or an unwritable cache means no answer.
 */
export async function checkForUpdate(o: {
  hostDir: string;
  currentVersion: string;
  baseUrl: string;
  now: Date;
  fetch?: typeof fetchManifest;
}): Promise<{ version: string; pi: string } | undefined> {
  const cached = readUpdateCheckState(o.hostDir);
  if (!isCheckDue(cached, o.now)) return newerThanCurrent(cached, o.currentVersion);

  try {
    const manifest = await (o.fetch ?? fetchManifest)(o.baseUrl, undefined, { timeoutMs: CHECK_TIMEOUT_MS });
    const state: UpdateCheckState = {
      checkedAt: o.now.toISOString(),
      latest: { version: manifest.version, pi: manifest.pi },
    };
    writeStateAtomic(o.hostDir, state);
    return newerThanCurrent(state, o.currentVersion);
  } catch (error) {
    if (error instanceof ReleaseNotFoundError || error instanceof HttpStatusError || error instanceof InvalidManifestError) {
      try {
        writeStateAtomic(o.hostDir, { checkedAt: o.now.toISOString(), ...(cached?.latest && { latest: cached.latest }) });
      } catch {}
    }
    return undefined;
  }
}

/**
 * Downloading a pinned archive and unpacking it, shared by the packager and the dev launcher so both fetch the same
 * bytes the same way. Every function throws on failure; callers decide whether that ends the process.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Windows' own `tar.exe` reads zip files; Git Bash's `tar` and PowerShell's `Expand-Archive` do not do it reliably. */
export const windowsTar = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

/** Runs a tool to completion. On failure throws with what the tool said (its last few lines), so the cause is not lost. */
function runChecked(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) {
    const said = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-5).join("\n");
    const how = result.error ? `: ${result.error.message}` : ` (exit ${result.status})`;
    throw new Error(`${command} ${args.join(" ")} failed${how}${said ? `\n${said}` : ""}`);
  }
}

export function sha256File(file) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

/**
 * Downloads `url` into `<cacheDir>/<file>`, or reuses the cached copy, and checks it against the pinned SHA-256.
 * `pinFile` names the pin in an error message. `log` receives the one line saying a download started.
 */
export async function fetchPinned({ url, file, expected, cacheDir, pinFile, log = console.log }) {
  if (!expected) throw new Error(`${pinFile} has no sha256 for ${file}`);
  const cached = join(cacheDir, file);
  if (existsSync(cached) && (await sha256File(cached)) === expected) return cached;

  mkdirSync(dirname(cached), { recursive: true });
  log(`downloading ${url}`);
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    // Node's own message is just "fetch failed"; the cause says why.
    throw new Error(`download of ${url} failed: ${error.cause?.message ?? error.message}`);
  }
  if (!response.ok || !response.body) throw new Error(`download of ${url} failed: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(cached));
  const actual = await sha256File(cached);
  if (actual !== expected) {
    rmSync(cached, { force: true });
    throw new Error(`${file} checksum mismatch: expected ${expected}, got ${actual}`);
  }
  return cached;
}

/** Extracts `archive` into an empty `workDir` and returns the single top-level folder every pinned archive has. */
export function extractArchive(archive, workDir) {
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  if (archive.endsWith(".zip")) {
    if (process.platform === "win32") runChecked(windowsTar(), ["-xf", archive, "-C", workDir]);
    else runChecked("unzip", ["-q", archive, "-d", workDir]);
  } else {
    runChecked("tar", ["-xzf", archive, "-C", workDir]);
  }
  const [top, ...rest] = readdirSync(workDir);
  if (!top || rest.length > 0) throw new Error(`unexpected layout in ${archive}`);
  return join(workDir, top);
}

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { ENV_NO_UPDATE_CHECK, envName, PRODUCT } from "../../src/product.js";

export interface Sandbox {
  root: string;
  home: string;
  /** `<home>/.rad` */
  stateDir: string;
  /** Working directory for spawned runs; kept apart from `home` so pi's project-level lookups never see `~/.pi`. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Writes `<home>/.pi/agent/settings.json` and `auth.json` sentinels that a run must never touch. */
  seedPersonalPi(): Promise<void>;
  /** Stable hash of relative paths, contents and mtimes under `dir`. */
  snapshot(dir: string): Promise<string>;
  dispose(): Promise<void>;
}

/** Provider credentials a sandboxed run must not inherit. `GITHUB_TOKEN` and `GH_TOKEN` are deliberately kept. */
function isProviderCredential(name: string): boolean {
  const key = name.toUpperCase();
  if (key === "GITHUB_TOKEN" || key === "GH_TOKEN") return false;
  return (
    key.endsWith("_API_KEY") ||
    key.endsWith("_TOKEN") ||
    key.includes("_ACCESS_KEY") ||
    key.startsWith("AWS_") ||
    key.startsWith("GOOGLE_") ||
    key.startsWith("AZURE_")
  );
}

/** Sets `name`, first removing every spelling of it so a stray `http_proxy` cannot shadow `HTTP_PROXY`. */
export function setEnvVar(env: NodeJS.ProcessEnv, name: string, value: string | undefined): void {
  for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
  if (value !== undefined) env[name] = value;
}

function buildEnv(home: string, stateDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || isProviderCredential(key) || key.toUpperCase().startsWith("PI_")) continue;
    env[key] = value;
  }
  setEnvVar(env, "HOME", home);
  setEnvVar(env, "USERPROFILE", home);
  setEnvVar(env, envName("HOME"), stateDir);
  setEnvVar(env, ENV_NO_UPDATE_CHECK, "1");
  setEnvVar(env, "NO_PROXY", "127.0.0.1,localhost");
  return env;
}

async function walk(dir: string, into: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    into.push(full);
    if (entry.isDirectory()) await walk(full, into);
  }
}

export async function createSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "rad-agent-sandbox-"));
  const home = join(root, "home");
  const stateDir = join(home, PRODUCT.stateDirName);
  const cwd = join(root, "work");
  await mkdir(home, { recursive: true });
  await mkdir(cwd, { recursive: true });

  return {
    root,
    home,
    stateDir,
    cwd,
    env: buildEnv(home, stateDir),
    async seedPersonalPi() {
      const agentDir = join(home, ".pi", "agent");
      await mkdir(agentDir, { recursive: true });
      await writeFile(join(agentDir, "settings.json"), JSON.stringify({ sentinel: "personal-pi-settings" }));
      await writeFile(join(agentDir, "auth.json"), JSON.stringify({ sentinel: { type: "api_key", key: "personal-pi-key" } }));
    },
    async snapshot(dir) {
      const hash = createHash("sha256");
      const entries: string[] = [];
      try {
        await walk(dir, entries);
      } catch {
        return hash.update("missing").digest("hex");
      }
      for (const full of entries.sort()) {
        const info = await stat(full);
        hash.update(`${relative(dir, full).split(sep).join("/")}\0${info.isDirectory() ? "dir" : "file"}\0${info.mtimeMs}\0`);
        if (info.isFile()) hash.update(await readFile(full));
        hash.update("\0");
      }
      return hash.digest("hex");
    },
    async dispose() {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

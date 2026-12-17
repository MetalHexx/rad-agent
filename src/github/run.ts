import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

export interface RunOptions {
  /**
   * Required. Every git and gh call site passes `neutralCwd()` so no repo's own configuration is read; the only other
   * cwd is the registry clone's folder, for the registry's own npm scripts (`source.ts`).
   */
  cwd: string;
  input?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export interface RunResult {
  /** `null` when the process was killed on timeout or could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The program does not exist (ENOENT). */
  missing?: boolean;
}

export type RunCommand = (file: string, args: string[], opts: RunOptions) => Promise<RunResult>;

/** A folder no repo controls, for every git and gh call: `os.tmpdir()`. */
export function neutralCwd(): string {
  return tmpdir();
}

const GIT_LOCATORS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
]);

/**
 * A copy of `env` for a git call: without the variables that point git at a repo or inject configuration. A
 * `GIT_DIR` would otherwise defeat the neutral cwd and let that repo's own config (a `credential.helper` shell
 * command, say) run.
 */
export function gitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (GIT_LOCATORS.has(upper) || upper.startsWith("GIT_CONFIG_KEY_") || upper.startsWith("GIT_CONFIG_VALUE_")) continue;
    copy[name] = value;
  }
  return copy;
}

const CONFIG_TIMEOUT_MS = 5000;

/** True when the person has chosen their own ssh command: `GIT_SSH_COMMAND`, `GIT_SSH` or `core.sshCommand`. */
async function hasOwnSsh(env: NodeJS.ProcessEnv, run: RunCommand): Promise<boolean> {
  if (env.GIT_SSH_COMMAND || env.GIT_SSH) return true;
  const result = await run("git", ["config", "--global", "--get", "core.sshCommand"], {
    cwd: neutralCwd(),
    env,
    timeoutMs: CONFIG_TIMEOUT_MS,
  });
  return result.code === 0 && result.stdout.trim() !== "";
}

/**
 * The environment for a git call that must never prompt on the terminal: `gitEnv(env)` with askpass and credential
 * prompts off, and `ssh` in BatchMode unless the person has chosen their own ssh command (overriding that would break
 * their clone).
 */
export async function promptlessGitEnv(env: NodeJS.ProcessEnv, run: RunCommand): Promise<NodeJS.ProcessEnv> {
  const base = gitEnv(env);
  const prompts: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" };
  if (!(await hasOwnSsh(base, run))) prompts.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
  return prompts;
}

/**
 * Runs a program with an argument list and no shell. On POSIX the child starts a new session with no controlling
 * terminal, so `ssh` and credential helpers cannot open `/dev/tty` and garble pi's TUI. Never rejects: a missing
 * program, a failure to start and a timeout all resolve.
 */
export const runCommand: RunCommand = (file, args, opts) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: opts.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
        detached: process.platform !== "win32",
      });
    } catch {
      finish({ code: null, stdout, stderr });
      return;
    }

    timer = setTimeout(() => {
      child.kill();
      finish({ code: null, stdout, stderr });
    }, opts.timeoutMs);

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({ code: null, stdout, stderr, ...(error.code === "ENOENT" ? { missing: true } : {}) });
    });
    child.on("close", (code) => finish({ code, stdout, stderr }));

    child.stdin.on("error", () => {});
    if (opts.input !== undefined) child.stdin.write(opts.input);
    child.stdin.end();
  });

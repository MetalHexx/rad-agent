import { gitEnv, neutralCwd, runCommand, type RunCommand } from "./run.js";

const TIMEOUT_MS = 5000;
const CREDENTIAL_REQUEST = "protocol=https\nhost=github.com\n\n";

function fromEnv(env: NodeJS.ProcessEnv): string | undefined {
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

async function fromGh(env: NodeJS.ProcessEnv, run: RunCommand): Promise<string | undefined> {
  const result = await run("gh", ["auth", "token", "--hostname", "github.com"], { cwd: neutralCwd(), env, timeoutMs: TIMEOUT_MS });
  if (result.code !== 0) return undefined;
  return result.stdout.trim() || undefined;
}

/**
 * `GIT_ASKPASS` is empty on purpose: git consults it, `core.askPass` and `SSH_ASKPASS` before
 * `GIT_TERMINAL_PROMPT`, and an editor's terminal may set it, which would pop a dialog at startup whose answer
 * became the "token".
 */
async function fromGitCredential(env: NodeJS.ProcessEnv, run: RunCommand): Promise<string | undefined> {
  const result = await run("git", ["credential", "fill"], {
    cwd: neutralCwd(),
    input: CREDENTIAL_REQUEST,
    env: { ...gitEnv(env), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" },
    timeoutMs: TIMEOUT_MS,
  });
  if (result.code !== 0) return undefined;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith("password=")) return line.slice("password=".length) || undefined;
  }
  return undefined;
}

/**
 * Borrows a GitHub token the person already has: `GH_TOKEN`, `GITHUB_TOKEN`, then `gh auth token`, then
 * `git credential fill`; `undefined` means anonymous. Tried afresh on every call, nothing is cached. Spawned
 * processes run from a neutral folder so no repo's config is read. The token is never logged or put in a message.
 */
export async function borrowGitHubToken(env: NodeJS.ProcessEnv, run: RunCommand = runCommand): Promise<string | undefined> {
  return fromEnv(env) ?? (await fromGh(env, run)) ?? (await fromGitCredential(env, run));
}

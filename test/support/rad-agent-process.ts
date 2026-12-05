import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setEnvVar, type Sandbox } from "./sandbox.js";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Display name from `product.json`, the only UI text the tests assert on. */
export const PRODUCT_NAME = (JSON.parse(readFileSync(join(REPO_ROOT, "product.json"), "utf8")) as { name: string }).name;

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const COMMAND_NAME = "rad-agent";

/** The command under test: the packaged build's launcher when `RAD_AGENT_BUILD_DIR` is set, else the compiled dev entry. */
export function radAgentCommand(): string[] {
  const buildDir = process.env.RAD_AGENT_BUILD_DIR;
  if (buildDir) {
    return [join(buildDir, "bin", process.platform === "win32" ? `${COMMAND_NAME}.cmd` : COMMAND_NAME)];
  }
  return [process.execPath, join(REPO_ROOT, "dist", "cli.js")];
}

/** The directory of the pi package this product embeds, in dev mode or inside a packaged build. */
export function piPackageDir(): string {
  const buildDir = process.env.RAD_AGENT_BUILD_DIR;
  const modules = buildDir ? join(buildDir, "app", "node_modules") : join(REPO_ROOT, "node_modules");
  return join(modules, "@earendil-works", "pi-coding-agent");
}

export function piBundledCli(): string {
  return join(piPackageDir(), "dist", "bundle", "cli.js");
}

function cmdQuote(arg: string): string {
  return `"${arg.replace(/"/g, '""')}"`;
}

/**
 * Spawns `command` with `args`. Windows `.cmd` launchers cannot be spawned directly, so they go through
 * `cmd.exe /d /s /c "<quoted line>"` with verbatim arguments.
 */
export function spawnCommand(
  command: string[],
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): ChildProcess {
  const [file, ...leading] = command;
  const options = { env, cwd, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"], windowsHide: true };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(file!)) {
    const line = [file!, ...leading, ...args].map(cmdQuote).join(" ");
    return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
      ...options,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(file!, [...leading, ...args], options);
}

/** Ends a process and, on Windows, everything it started (a `.cmd` launcher leaves its child behind otherwise). */
export function terminate(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    child.kill("SIGTERM");
  }
}

function exited(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once("close", (code) => resolve(code)));
}

/** Runs `command args` to completion with stdin closed, rejecting on timeout. */
export function runCommand(
  command: string[],
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs = 120_000,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, args, env, cwd);
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.stdin!.end();
    const timer = setTimeout(() => {
      terminate(child);
      reject(new Error(`timed out after ${timeoutMs} ms: ${args.join(" ")}\n${stderr.slice(-2000)}`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** The sandbox environment with `extra` applied on top; an undefined value removes the variable. */
export function mergeEnv(base: NodeJS.ProcessEnv, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const [key, value] of Object.entries(extra ?? {})) setEnvVar(env, key, value);
  return env;
}

export function runOnce(args: string[], sandbox: Sandbox, extraEnv?: NodeJS.ProcessEnv): Promise<RunResult> {
  return runCommand(radAgentCommand(), args, mergeEnv(sandbox.env, extraEnv), sandbox.cwd);
}

export type RpcRecord = Record<string, unknown> & { type?: string };

export interface RpcSession {
  send(obj: unknown): void;
  waitFor(predicate: (record: RpcRecord) => boolean, timeoutMs: number): Promise<RpcRecord>;
  /** Every JSON record received on stdout, in order. */
  records: RpcRecord[];
  /** Stdout lines that were not valid JSON objects; strict JSONL means this stays empty. */
  badLines: string[];
  stderr(): string;
  close(): Promise<void>;
}

/** Starts the command with `args` and speaks strict JSONL to it: records are split on `\n` only, never U+2028/2029. */
export function startRpc(args: string[], sandbox: Sandbox, extraEnv?: NodeJS.ProcessEnv): RpcSession {
  const child = spawnCommand(radAgentCommand(), args, mergeEnv(sandbox.env, extraEnv), sandbox.cwd);
  const records: RpcRecord[] = [];
  const badLines: string[] = [];
  const listeners = new Set<() => void>();
  let stderr = "";
  let pending = "";
  let done = false;

  const ingest = (line: string): void => {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (text === "") return;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      records.push(parsed as RpcRecord);
    } catch {
      badLines.push(text);
    }
    for (const notify of [...listeners]) notify();
  };

  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    pending += chunk;
    let index: number;
    while ((index = pending.indexOf("\n")) !== -1) {
      ingest(pending.slice(0, index));
      pending = pending.slice(index + 1);
    }
  });
  child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const closed = exited(child).then((code) => {
    done = true;
    if (pending) ingest(pending);
    for (const notify of [...listeners]) notify();
    return code;
  });
  child.stdin!.on("error", () => {});

  return {
    records,
    badLines,
    stderr: () => stderr,
    send(obj) {
      child.stdin!.write(`${JSON.stringify(obj)}\n`);
    },
    waitFor(predicate, timeoutMs) {
      return new Promise((resolve, reject) => {
        const check = (): boolean => {
          const hit = records.find(predicate);
          if (hit) {
            cleanup();
            resolve(hit);
            return true;
          }
          if (done) {
            cleanup();
            reject(new Error(`process exited before the expected record arrived\nstderr: ${stderr.slice(-2000)}`));
            return true;
          }
          return false;
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(
            new Error(
              `no matching record within ${timeoutMs} ms; got ${JSON.stringify(records.map((r) => r.type))}\nstderr: ${stderr.slice(-2000)}`,
            ),
          );
        }, timeoutMs);
        const cleanup = (): void => {
          clearTimeout(timer);
          listeners.delete(check);
        };
        if (!check()) listeners.add(check);
      });
    },
    async close() {
      child.stdin!.end();
      const grace = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 10_000).unref());
      if ((await Promise.race([closed, grace])) === "timeout") {
        terminate(child);
        await closed;
      }
    },
  };
}

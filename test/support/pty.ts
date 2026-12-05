import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export interface PtySession {
  /** Everything the program has written to the terminal so far. */
  output(): string;
  write(data: string): void;
  waitForOutput(text: string, timeoutMs: number): Promise<void>;
  /** Resolves true once the process has exited, false if it is still running after `timeoutMs`. */
  waitForExit(timeoutMs: number): Promise<boolean>;
  kill(): void;
}

/** True where the util-linux or BSD `script` utility is available (never on Windows). */
export function ptyAvailable(): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("sh", ["-c", "command -v script"], { stdio: "ignore" }).status === 0;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs `command` inside a pty by way of `script`: Linux `script -qfec "<cmd>" /dev/null`,
 * macOS `script -q /dev/null <cmd> <args...>`.
 */
export function startPty(command: string[], env: NodeJS.ProcessEnv, cwd: string): PtySession {
  const ptyEnv = { ...env, TERM: "xterm-256color" };
  const args =
    process.platform === "darwin"
      ? ["-q", "/dev/null", ...command]
      : ["-qfec", `stty cols 120 rows 40; exec ${command.map(shellQuote).join(" ")}`, "/dev/null"];
  const child: ChildProcess = spawn("script", args, { env: ptyEnv, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  let exited = child.exitCode !== null;
  const watchers = new Set<() => void>();
  const notify = (): void => watchers.forEach((watch) => watch());

  child.stdout!.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
    notify();
  });
  child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stdin!.on("error", () => {});
  child.on("close", () => {
    exited = true;
    notify();
  });

  const waitUntil = (condition: () => boolean, timeoutMs: number): Promise<boolean> =>
    new Promise((resolve) => {
      const finish = (value: boolean): void => {
        clearTimeout(timer);
        watchers.delete(check);
        resolve(value);
      };
      const check = (): void => {
        if (condition()) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      watchers.add(check);
      check();
    });

  return {
    output: () => output,
    write: (data) => void child.stdin!.write(data),
    async waitForOutput(text, timeoutMs) {
      if (!(await waitUntil(() => output.includes(text) || exited, timeoutMs)) || !output.includes(text)) {
        throw new Error(`pty output never contained ${JSON.stringify(text)}; tail: ${JSON.stringify(output.slice(-1000))}`);
      }
    },
    waitForExit: (timeoutMs) => waitUntil(() => exited, timeoutMs),
    kill() {
      if (!exited) child.kill("SIGKILL");
    },
  };
}

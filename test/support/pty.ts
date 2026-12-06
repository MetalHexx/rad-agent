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

/**
 * macOS's BSD `script` refuses to run unless its own stdin is a terminal, and ours is a pipe. Python's `pty` module
 * opens the pty itself, so it works either way. Linux uses util-linux `script`; set `RAD_AGENT_TEST_PTY=python` to
 * try the Python route there.
 */
const usePython = (): boolean => process.platform === "darwin" || process.env.RAD_AGENT_TEST_PTY === "python";

const PYTHON_PTY = "import pty, sys; sys.exit(pty.spawn(['sh', '-c', sys.argv[1]]) >> 8)";

/** True where a pty can be opened for a test: `script` on Linux, `python3` on macOS (never on Windows). */
export function ptyAvailable(): boolean {
  if (process.platform === "win32") return false;
  const probe = usePython() ? "command -v python3" : "command -v script";
  return spawnSync("sh", ["-c", probe], { stdio: "ignore" }).status === 0;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Runs `command` in a 120 by 40 pty: through util-linux `script` on Linux, through Python's `pty` on macOS. */
export function startPty(command: string[], env: NodeJS.ProcessEnv, cwd: string): PtySession {
  const ptyEnv = { ...env, TERM: "xterm-256color" };
  const line = `stty cols 120 rows 40; exec ${command.map(shellQuote).join(" ")}`;
  const [file, args] = usePython()
    ? ["python3", ["-c", PYTHON_PTY, line]]
    : ["script", ["-qfec", line, "/dev/null"]];
  const child: ChildProcess = spawn(file, args, { env: ptyEnv, cwd, stdio: ["pipe", "pipe", "pipe"] });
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

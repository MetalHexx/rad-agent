import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { gitEnv, neutralCwd, runCommand } from "../../../src/registry/run.js";

const node = (script: string, input?: string, timeoutMs = 10_000) =>
  runCommand(process.execPath, ["-e", script], { cwd: tmpdir(), input, timeoutMs });

describe("runCommand", () => {
  it("captures output and the exit code, and feeds stdin", async () => {
    const result = await node("process.stdin.on('data', d => { process.stdout.write('got:' + d); process.stderr.write('warn'); process.exit(3); })", "hello");
    expect(result).toMatchObject({ code: 3, stdout: "got:hello", stderr: "warn" });
  });

  it("runs in the cwd it is given", async () => {
    const result = await node("process.stdout.write(process.cwd())");
    expect(realpathSync(result.stdout)).toBe(realpathSync(neutralCwd()));
  });

  it("resolves with missing for a program that does not exist", async () => {
    const result = await runCommand("rad-agent-no-such-program", [], { cwd: tmpdir(), timeoutMs: 5000 });
    expect(result).toMatchObject({ code: null, missing: true });
  });

  it("kills a slow child on timeout and resolves", async () => {
    const result = await node("setTimeout(() => {}, 30000)", undefined, 300);
    expect(result.code).toBeNull();
    expect(result.missing).toBeUndefined();
  });

  it("passes the env it is given", async () => {
    const result = await runCommand(process.execPath, ["-e", "process.stdout.write(process.env.RR_PROBE ?? '')"], {
      cwd: tmpdir(),
      env: { ...process.env, RR_PROBE: "yes" },
      timeoutMs: 10_000,
    });
    expect(result.stdout).toBe("yes");
  });
});

describe("gitEnv", () => {
  it("drops the variables that point git at a repo or inject config, and keeps the rest", () => {
    const env = {
      PATH: "x",
      HOME: "/h",
      GIT_DIR: "/evil/.git",
      GIT_WORK_TREE: "/evil",
      GIT_COMMON_DIR: "c",
      GIT_INDEX_FILE: "i",
      GIT_OBJECT_DIRECTORY: "o",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: "a",
      GIT_NAMESPACE: "n",
      GIT_CEILING_DIRECTORIES: "c",
      GIT_CONFIG: "f",
      GIT_CONFIG_PARAMETERS: "p",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "!evil",
      GIT_SSH_COMMAND: "ssh -i key",
      GIT_ASKPASS: "ask",
    };
    expect(gitEnv(env)).toEqual({ PATH: "x", HOME: "/h", GIT_SSH_COMMAND: "ssh -i key", GIT_ASKPASS: "ask" });
    expect(env.GIT_DIR).toBe("/evil/.git");
  });
});

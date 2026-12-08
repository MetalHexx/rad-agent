import { describe, expect, it } from "vitest";
import { borrowGitHubToken } from "../../../src/registry/credentials.js";
import { neutralCwd, type RunCommand } from "../../../src/registry/run.js";

interface Call {
  file: string;
  args: string[];
  opts: Parameters<RunCommand>[2];
}

function fake(answers: Record<string, Awaited<ReturnType<RunCommand>>>): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = async (file, args, opts) => {
    calls.push({ file, args, opts });
    return answers[file] ?? { code: null, stdout: "", stderr: "", missing: true };
  };
  return { run, calls };
}

const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });

describe("borrowGitHubToken", () => {
  it("prefers GH_TOKEN, then GITHUB_TOKEN, and spawns nothing", async () => {
    const { run, calls } = fake({});
    expect(await borrowGitHubToken({ GH_TOKEN: "one", GITHUB_TOKEN: "two" }, run)).toBe("one");
    expect(await borrowGitHubToken({ GH_TOKEN: "", GITHUB_TOKEN: "two" }, run)).toBe("two");
    expect(calls).toEqual([]);
  });

  it("asks gh next, from a neutral folder", async () => {
    const { run, calls } = fake({ gh: ok("ghtoken\n") });
    expect(await borrowGitHubToken({}, run)).toBe("ghtoken");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ file: "gh", args: ["auth", "token", "--hostname", "github.com"] });
    expect(calls[0]!.opts.cwd).toBe(neutralCwd());
  });

  it("falls through a missing gh, a failing gh and an empty answer to git credential fill", async () => {
    for (const gh of [{ code: null, stdout: "", stderr: "", missing: true }, { code: 1, stdout: "x", stderr: "" }, ok("  \n")]) {
      const { run, calls } = fake({ gh, git: ok("protocol=https\nhost=github.com\nusername=me\npassword=gitpass\n") });
      expect(await borrowGitHubToken({ FOO: "bar" }, run)).toBe("gitpass");
      const git = calls[1]!;
      expect(git).toMatchObject({ file: "git", args: ["credential", "fill"] });
      expect(git.opts.cwd).toBe(neutralCwd());
      expect(git.opts.input).toBe("protocol=https\nhost=github.com\n\n");
      expect(git.opts.env).toMatchObject({ FOO: "bar", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" });
    }
  });

  it("is anonymous when every source fails, and tries them all again on the next call", async () => {
    const { run, calls } = fake({ gh: { code: 1, stdout: "", stderr: "" }, git: { code: 128, stdout: "", stderr: "" } });
    expect(await borrowGitHubToken({}, run)).toBeUndefined();
    expect(await borrowGitHubToken({}, run)).toBeUndefined();
    expect(calls.map((call) => call.file)).toEqual(["gh", "git", "gh", "git"]);
  });

  it("picks up a login made between calls", async () => {
    let loggedIn = false;
    const run: RunCommand = async (file) => (file === "gh" && loggedIn ? ok("fresh") : { code: 1, stdout: "", stderr: "" });
    expect(await borrowGitHubToken({}, run)).toBeUndefined();
    loggedIn = true;
    expect(await borrowGitHubToken({}, run)).toBe("fresh");
  });

  it("treats git output without a password line as anonymous", async () => {
    const { run } = fake({ git: ok("protocol=https\nhost=github.com\n") });
    expect(await borrowGitHubToken({}, run)).toBeUndefined();
  });

  it("keeps GIT_DIR and config injection out of the git credential call", async () => {
    const { run, calls } = fake({ gh: { code: 1, stdout: "", stderr: "" }, git: ok("password=p\n") });
    await borrowGitHubToken({ GIT_DIR: "/evil/.git", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", KEEP: "1" }, run);
    const env = calls.find((call) => call.file === "git")!.opts.env!;
    expect(env).toMatchObject({ KEEP: "1", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" });
    expect(Object.keys(env).filter((name) => /^GIT_(DIR|CONFIG)/.test(name))).toEqual([]);
  });
});

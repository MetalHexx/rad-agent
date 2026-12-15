import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The launcher is plain .mjs under the skill folder; importing it by a computed URL keeps it free of type declarations.
const root = resolve(import.meta.dirname, "..", "..");
const skill = join(root, ".claude", "skills", "rad-agent-dev");
const load = async (file: string) => import(pathToFileURL(join(skill, "scripts", "lib", file)).href);
const scenarios = await load("scenarios.mjs");
const windows = await load("window.mjs");
const prepare = await load("prepare.mjs");

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "rad-dev-test-"));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("scenarios", () => {
  const valid = { title: "A user", use: "something shows", look: ["one"], env: { A: "1" } };

  it("loads pristine from the skill folder", () => {
    const all = scenarios.loadScenarios(join(skill, "scenarios"));
    expect(all.map((s: { name: string }) => s.name)).toContain("pristine");
    expect(scenarios.listText(all)).toContain("pristine:");
  });

  it("fills in defaults and trims", () => {
    expect(scenarios.parseScenario("a-b", { title: " T ", use: " u " })).toEqual({ name: "a-b", title: "T", use: "u", look: [], env: {} });
  });

  it.each([
    ["a bad name", "Bad Name", valid],
    ["an unknown key", "x", { ...valid, extra: 1 }],
    ["a missing title", "x", { use: "u" }],
    ["an empty use", "x", { title: "t", use: " " }],
    ["a look that is not a list", "x", { ...valid, look: "one" }],
    ["a look with a non-string", "x", { ...valid, look: [1] }],
    ["an env value that is not a string", "x", { ...valid, env: { A: 1 } }],
    ["an array", "x", []],
  ])("rejects %s", (_what, name, value) => {
    expect(() => scenarios.parseScenario(name, value)).toThrow();
  });

  it("keeps an agent object of app settings, and leaves the key out when there is none", () => {
    const agent = { defaultProvider: "anthropic", defaultModel: "claude-haiku-5-5", defaultThinkingLevel: "low" };
    expect(scenarios.parseScenario("a", { ...valid, agent })).toMatchObject({ agent });
    expect(scenarios.parseScenario("a", { ...valid, agent: {} })).not.toHaveProperty("agent");
    expect(scenarios.parseScenario("a", valid)).not.toHaveProperty("agent");
  });

  it.each([
    ["an agent that is not an object", { ...valid, agent: "haiku" }],
    ["an agent that is a list", { ...valid, agent: ["haiku"] }],
    ["an agent setting the launcher does not know", { ...valid, agent: { theme: "dark" } }],
    ["an agent setting that is not a string", { ...valid, agent: { defaultModel: 5 } }],
    ["an agent setting that is blank", { ...valid, agent: { defaultModel: " " } }],
  ])("rejects %s", (_what, value) => {
    expect(() => scenarios.parseScenario("x", value)).toThrow(/agent/);
  });

  it("asks pristine for a small model at low thinking", () => {
    const pristine = scenarios.loadScenarios(join(skill, "scenarios")).find((s: { name: string }) => s.name === "pristine");
    expect(pristine.agent).toEqual({ defaultProvider: "anthropic", defaultModel: "claude-haiku-5-5", defaultThinkingLevel: "low" });
  });

  it("skips a folder without a scenario.json and says plainly when a file is not JSON", () => {
    mkdirSync(join(scratch, "empty"));
    mkdirSync(join(scratch, "broken"));
    writeFileSync(join(scratch, "broken", "scenario.json"), "{nope");
    expect(() => scenarios.loadScenarios(scratch)).toThrow(/broken.*not valid JSON/);
    rmSync(join(scratch, "broken"), { recursive: true });
    expect(scenarios.loadScenarios(scratch)).toEqual([]);
    expect(scenarios.listText([])).toMatch(/no scenarios/);
  });
});

describe("run arguments", () => {
  it("reads the scenario, --no-window and any number of --env", () => {
    expect(scenarios.parseRunArgs(["pristine"])).toEqual({ name: "pristine", noWindow: false, env: {} });
    expect(scenarios.parseRunArgs(["--env", "NO_COLOR=1", "pristine", "--no-window", "--env", "A=b=c", "--env", "E="])).toEqual({
      name: "pristine",
      noWindow: true,
      env: { NO_COLOR: "1", A: "b=c", E: "" },
    });
    expect(scenarios.parseRunArgs([])).toEqual({ name: undefined, noWindow: false, env: {} });
  });

  it("reads --cwd as the folder the app starts in, in any position", () => {
    expect(scenarios.parseRunArgs(["pristine", "--cwd", "C:\\work\\thing"]).cwd).toBe("C:\\work\\thing");
    expect(scenarios.parseRunArgs(["--cwd", "../repo", "pristine", "--no-window"])).toEqual({ name: "pristine", noWindow: true, env: {}, cwd: "../repo" });
    expect(scenarios.parseRunArgs(["pristine"]).cwd).toBeUndefined();
  });

  it.each([
    [["pristine", "--env"], /--env needs NAME=VALUE/],
    [["pristine", "--env", "NOEQUALS"], /--env needs NAME=VALUE/],
    [["pristine", "--env", "=x"], /--env needs NAME=VALUE/],
    [["pristine", "--env", "1BAD=x"], /--env needs NAME=VALUE/],
    [["pristine", "--cwd"], /--cwd needs a folder/],
    [["pristine", "--cwd", ""], /--cwd needs a folder/],
    [["pristine", "--cwd", "--no-window"], /--cwd needs a folder/],
    [["pristine", "--frob"], /unknown option --frob/],
    [["pristine", "other"], /unexpected argument other/],
  ])("rejects %j", (args, message) => {
    expect(() => scenarios.parseRunArgs(args)).toThrow(message);
  });
});

describe("window plans", () => {
  const base = { node: "/n/node", script: "/r/dev.mjs", runDir: "/tmp/run" };
  const only = (...found: string[]) => (command: string) => found.includes(command);

  it("opens Windows Terminal when it is there, with the title and the exec command", () => {
    const plan = windows.windowPlan({ ...base, platform: "win32", env: {}, has: only("wt.exe") });
    expect(plan).toMatchObject({ id: "wt", command: "wt.exe" });
    expect(plan.args).toEqual(["-w", "new", "--title", "dev", "/n/node", "/r/dev.mjs", "exec", "/tmp/run"]);
    expect(windows.windowPlan({ ...base, platform: "win32", env: {}, has: only("wt.exe"), title: "rad-agent-dev" }).args.slice(0, 4)).toEqual(["-w", "new", "--title", "rad-agent-dev"]);
  });

  it("falls back to a console window through cmd on Windows, quoted for `start`", () => {
    const plan = windows.windowPlan({ ...base, platform: "win32", env: {}, has: only() });
    expect(plan).toMatchObject({ id: "cmd", command: "cmd.exe", verbatim: true });
    expect(plan.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(plan.args[3]).toBe('"start "dev" "/n/node" "/r/dev.mjs" exec "/tmp/run""');
  });

  it("opens a .command file with `open` on macOS, and has no plan without `open`", () => {
    const plan = windows.windowPlan({ ...base, platform: "darwin", env: {}, has: only("open") });
    expect(plan).toMatchObject({ id: "mac", command: "open" });
    expect(plan.args).toEqual([join("/tmp/run", "launch.command")]);
    expect(plan.file.text).toBe("#!/bin/sh\nexec '/n/node' '/r/dev.mjs' exec '/tmp/run'\n");
    expect(windows.windowPlan({ ...base, platform: "darwin", env: {}, has: only() })).toBeUndefined();
  });

  it("uses the first Linux terminal it finds, in order, running a launch.sh", () => {
    const env = { DISPLAY: ":0" };
    const sh = join("/tmp/run", "launch.sh");
    const expected: Array<[string, string[]]> = [
      ["x-terminal-emulator", ["-e", "sh", sh]],
      ["gnome-terminal", ["--", "sh", sh]],
      ["konsole", ["-e", "sh", sh]],
      ["xfce4-terminal", ["-x", "sh", sh]],
      ["kitty", ["sh", sh]],
      ["alacritty", ["-e", "sh", sh]],
      ["wezterm", ["start", "--", "sh", sh]],
      ["xterm", ["-e", "sh", sh]],
    ];
    for (const [command, args] of expected) {
      const plan = windows.windowPlan({ ...base, platform: "linux", env, has: only(command) });
      expect(plan, command).toMatchObject({ id: command, command, args });
    }
    expect(windows.windowPlan({ ...base, platform: "linux", env, has: only("xterm", "konsole") }).command).toBe("konsole");
  });

  it("has no Linux plan without a display, or without any known terminal", () => {
    expect(windows.windowPlan({ ...base, platform: "linux", env: {}, has: only("xterm") })).toBeUndefined();
    expect(windows.windowPlan({ ...base, platform: "linux", env: { DISPLAY: ":0" }, has: only() })).toBeUndefined();
    expect(windows.windowPlan({ ...base, platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, has: only("xterm") })).toBeDefined();
  });

  it("has no plan on an unknown platform", () => {
    expect(windows.windowPlan({ ...base, platform: "freebsd", env: { DISPLAY: ":0" }, has: only("xterm") })).toBeUndefined();
  });

  it("builds a command to paste that starts with a bare node, so PowerShell, cmd and POSIX shells all take it", () => {
    expect(windows.pasteCommand("win32", "C:\\r d\\dev.mjs", "C:\\t\\run")).toBe('node "C:\\r d\\dev.mjs" exec "C:\\t\\run"');
    expect(windows.pasteCommand("linux", "/r/dev.mjs", "/t/it's")).toBe("node '/r/dev.mjs' exec '/t/it'\\''s'");
  });

  it("finds a command on PATH, and reports a missing one", () => {
    const win = process.platform === "win32";
    const file = join(scratch, win ? "tool.cmd" : "tool");
    writeFileSync(file, "");
    if (!win) chmodSync(file, 0o755);
    const env = { PATH: scratch, PATHEXT: ".CMD" };
    expect(windows.hasCommand("tool", env)).toBe(true);
    expect(windows.hasCommand("missing", env)).toBe(false);
  });

  it("ignores the quotes some Windows PATH entries carry", () => {
    const win = process.platform === "win32";
    const file = join(scratch, win ? "tool.cmd" : "tool");
    writeFileSync(file, "");
    if (!win) chmodSync(file, 0o755);
    expect(windows.hasCommand("tool", { PATH: `"${scratch}"`, PATHEXT: ".CMD" })).toBe(true);
  });

  it("writes the launcher script and starts the window with the arguments it was given", async () => {
    const launcher = join(scratch, "launch.sh");
    const calls: unknown[][] = [];
    const fake = (command: string, args: string[], options: object) => {
      calls.push([command, args, options]);
      const handlers: Record<string, () => void> = {};
      queueMicrotask(() => handlers.spawn?.());
      return { once: (event: string, fn: () => void) => void (handlers[event] = fn), unref: () => {} };
    };
    const plan = { command: "xterm", args: ["-e", "sh", launcher], file: { path: launcher, text: "#!/bin/sh\n" } };
    await expect(windows.openWindow(plan, fake)).resolves.toEqual({ ok: true });
    expect(readFileSync(launcher, "utf8")).toBe("#!/bin/sh\n");
    expect(calls[0]).toEqual(["xterm", ["-e", "sh", launcher], { detached: true, stdio: "ignore", windowsVerbatimArguments: false }]);
  });

  it("reports a window that would not start instead of throwing", async () => {
    const fake = () => ({ once: (event: string, fn: (e?: Error) => void) => void (event === "error" && queueMicrotask(() => fn(new Error("nope")))), unref: () => {} });
    await expect(windows.openWindow({ command: "x", args: [] }, fake)).resolves.toEqual({ ok: false, error: "nope" });
  });
});

describe("the app's environment", () => {
  it("drops pi's variables and provider credentials, and keeps the rest, git's token included", () => {
    const env = prepare.buildChildEnv(
      { HOME: "/h", PATH: "/bin", PI_CODING_AGENT_DIR: "/x", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", AWS_REGION: "r", GOOGLE_X: "g", AZURE_Y: "a", SOME_TOKEN: "t", ANTHROPIC_IDENTITY_TOKEN_FILE: "/f", AWS_WEB_IDENTITY_TOKEN_FILE: "/f", DB_PASSWORD: "p", APP_SECRET: "s", GITHUB_TOKEN: "keep", GH_TOKEN: "keep", EDITOR: "vi" },
      {},
      "linux",
    );
    expect(env).toEqual({ HOME: "/h", PATH: "/bin", GITHUB_TOKEN: "keep", GH_TOKEN: "keep", EDITOR: "vi" });
  });

  it("drops NO_COLOR and FORCE_COLOR whatever their case, so a parent shell never decides the colours", () => {
    const env = prepare.buildChildEnv({ PATH: "/bin", NO_COLOR: "1", FORCE_COLOR: "0", no_color: "1", TERM: "xterm-256color", COLORTERM: "truecolor" }, {}, "linux");
    expect(env).toEqual({ PATH: "/bin", TERM: "xterm-256color", COLORTERM: "truecolor" });
    expect(prepare.isScrubbed("No_Color")).toBe(true);
    expect(prepare.isScrubbed("TERM")).toBe(false);
  });

  it("still sets NO_COLOR when the run asks for it", () => {
    const env = prepare.buildChildEnv({ NO_COLOR: "1" }, { set: { NO_COLOR: "1" } }, "linux");
    expect(env).toEqual({ NO_COLOR: "1" });
    expect(prepare.buildChildEnv({}, { set: { FORCE_COLOR: "1" } }, "linux")).toEqual({ FORCE_COLOR: "1" });
  });

  it("applies the run's variables, the scenario's last, and appends to PATH without repeating", () => {
    const set = { RAD_AGENT_HOME: "/state", RAD_AGENT_NO_UPDATE_CHECK: "1", RAD_AGENT_HOME_2: "a" };
    const env = prepare.buildChildEnv({ PATH: "/bin:/tools" }, { set: { ...set, RAD_AGENT_NO_UPDATE_CHECK: "0" }, pathAppend: ["/tools", "/dev-tools"] }, "linux");
    expect(env.RAD_AGENT_NO_UPDATE_CHECK).toBe("0");
    expect(env.RAD_AGENT_HOME).toBe("/state");
    expect(env.PATH).toBe("/bin:/tools:/dev-tools");
  });

  it("keeps the Windows spelling of PATH, uses `;`, and ignores case when comparing folders", () => {
    const env = prepare.buildChildEnv({ Path: "C:\\a;C:\\DEV-TOOLS" }, { pathAppend: ["c:\\dev-tools", "C:\\b"] }, "win32");
    expect(Object.keys(env)).toEqual(["Path"]);
    expect(env.Path).toBe("C:\\a;C:\\DEV-TOOLS;C:\\b");
  });

  it("does not change the environment it was given", () => {
    const base = { PATH: "/bin", PI_X: "1" };
    prepare.buildChildEnv(base, { set: { A: "1" }, pathAppend: ["/t"] }, "linux");
    expect(base).toEqual({ PATH: "/bin", PI_X: "1" });
  });
});

describe("the app's agent settings", () => {
  const settings = (state: string) => join(state, "agent", "settings.json");
  const agent = { defaultProvider: "anthropic", defaultModel: "claude-haiku-5-5", defaultThinkingLevel: "low" };

  it("creates the file when there is none", () => {
    expect(prepare.applyAgentSettings(scratch, agent)).toBeUndefined();
    expect(JSON.parse(readFileSync(settings(scratch), "utf8"))).toEqual(agent);
  });

  it("replaces only its own keys, so another setting and a model /login wrote are kept or overwritten as asked", () => {
    mkdirSync(join(scratch, "agent"), { recursive: true });
    writeFileSync(settings(scratch), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-x", theme: "light", lastChangelogVersion: "1.2.3" }));
    expect(prepare.applyAgentSettings(scratch, agent)).toBeUndefined();
    expect(JSON.parse(readFileSync(settings(scratch), "utf8"))).toEqual({ ...agent, theme: "light", lastChangelogVersion: "1.2.3" });
  });

  it("does nothing for no settings", () => {
    expect(prepare.applyAgentSettings(scratch, undefined)).toBeUndefined();
    expect(prepare.applyAgentSettings(scratch, {})).toBeUndefined();
    expect(existsSync(join(scratch, "agent"))).toBe(false);
  });

  it("returns a problem instead of throwing when the settings cannot be written", () => {
    writeFileSync(join(scratch, "agent"), "I am a file, not a folder");
    expect(prepare.applyAgentSettings(scratch, agent)).toMatch(/could not be written .*so the agent settings were not applied/);
    expect(readFileSync(join(scratch, "agent"), "utf8")).toBe("I am a file, not a folder");
  });

  it.each([["is not JSON", "{nope"], ["is a list", "[]"], ["is null", "null"]])("leaves a file that %s as it was and says so", (_what, text) => {
    mkdirSync(join(scratch, "agent"), { recursive: true });
    writeFileSync(settings(scratch), text);
    expect(prepare.applyAgentSettings(scratch, agent)).toMatch(/not applied|were not applied/);
    expect(readFileSync(settings(scratch), "utf8")).toBe(text);
  });
});

describe("first-time setup, remembered", () => {
  it("is first with no record or when forced, a refresh when the lockfile moved, and nothing otherwise", () => {
    expect(prepare.setupAction(undefined, "a")).toBe("first");
    expect(prepare.setupAction({ lock: "a" }, "a", true)).toBe("first");
    expect(prepare.setupAction({ lock: "a" }, "b")).toBe("refresh");
    expect(prepare.setupAction({ lock: "a" }, "a")).toBe("none");
  });

  it("reads back what was written, and a missing or broken record is no record", () => {
    expect(prepare.readSetup(scratch)).toBeUndefined();
    prepare.writeSetup(scratch, { lock: "abc" });
    expect(prepare.readSetup(scratch)).toEqual({ lock: "abc" });
    writeFileSync(join(scratch, ".cache", "dev-setup.json"), "{nope");
    expect(prepare.readSetup(scratch)).toBeUndefined();
  });

  it("hashes the lockfile, so any change to it shows", () => {
    writeFileSync(join(scratch, "package-lock.json"), "one");
    const one = prepare.lockHash(scratch);
    expect(one).toMatch(/^[0-9a-f]{16}$/);
    writeFileSync(join(scratch, "package-lock.json"), "two");
    expect(prepare.lockHash(scratch)).not.toBe(one);
  });
});

describe("node version", () => {
  it.each([
    ["v22.19.0", "22.19.0", true],
    ["24.11.0", "22.19.0", true],
    ["22.18.9", "22.19.0", false],
    ["21.99.99", "22.19.0", false],
    ["v22.19.1-nightly", "22.19.0", true],
  ])("%s against %s is %s", (have, floor, expected) => {
    expect(prepare.meetsNode(have, floor)).toBe(expected);
  });

  it("reads the floor from package.json", () => {
    expect(prepare.nodeFloor(root)).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("the build check", () => {
  const touch = (file: string, seconds: number) => utimesSync(file, seconds, seconds);

  /** Writes the stamp the launcher would, for the sources as they are now, at `seconds`. */
  function stampAt(repo: string, seconds: number): void {
    const stamp = join(repo, "dist", ".dev-stamp");
    writeFileSync(stamp, `${prepare.sourceState(repo).listHash}\n`);
    touch(stamp, seconds);
  }

  function fakeRepo(): string {
    for (const dir of ["src/tui-components", "dist"]) mkdirSync(join(scratch, dir), { recursive: true });
    for (const file of ["src/cli.ts", "src/tui-components/a.ts", "product.json", "brand.json", "tsconfig.json", "tsconfig.build.json", "dist/cli.js"]) {
      writeFileSync(join(scratch, file), "");
      touch(join(scratch, file), 1_000);
    }
    return scratch;
  }

  it("is stale with no stamp, or no dist, and fresh once stamped after the sources", () => {
    const repo = fakeRepo();
    expect(prepare.isBuildStale(repo)).toBe(true);
    stampAt(repo, 2_000);
    expect(prepare.isBuildStale(repo)).toBe(false);
    rmSync(join(repo, "dist", "cli.js"));
    expect(prepare.isBuildStale(repo)).toBe(true);
  });

  it("goes stale when a source file is deleted or renamed, though nothing is newer", () => {
    const repo = fakeRepo();
    stampAt(repo, 2_000);
    rmSync(join(repo, "src", "tui-components", "a.ts"));
    expect(prepare.isBuildStale(repo)).toBe(true);
    stampAt(repo, 2_000);
    expect(prepare.isBuildStale(repo)).toBe(false);
  });

  it.each(["src/tui-components/a.ts", "product.json", "brand.json", "tsconfig.build.json"])("goes stale when %s changes", (file) => {
    const repo = fakeRepo();
    stampAt(repo, 2_000);
    touch(join(repo, file), 3_000);
    expect(prepare.isBuildStale(repo)).toBe(true);
  });
});

describe("run folders", () => {
  it("creates empty state and workspace folders named for the scenario and the time", () => {
    const run = prepare.createRunFolder(scratch, "pristine", new Date("2026-12-07T05:13:53.754Z"));
    expect(run.dir).toBe(join(scratch, "pristine-20261207-051353754"));
    expect(existsSync(run.state) && existsSync(run.workspace)).toBe(true);
  });

  it("copies seed/ into the state folder and workspace/ into the workspace", () => {
    const scenario = join(scratch, "scenario");
    mkdirSync(join(scenario, "seed", "agent"), { recursive: true });
    mkdirSync(join(scenario, "workspace"), { recursive: true });
    writeFileSync(join(scenario, "seed", "agent", "settings.json"), "{}");
    writeFileSync(join(scenario, "workspace", "notes.txt"), "hi");
    const run = prepare.createRunFolder(join(scratch, "runs"), "x");
    prepare.seedRun(scenario, run);
    expect(readFileSync(join(run.state, "agent", "settings.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(run.workspace, "notes.txt"), "utf8")).toBe("hi");
  });

  it("copes with a scenario that has no seed or workspace", () => {
    const run = prepare.createRunFolder(join(scratch, "runs"), "x");
    expect(() => prepare.seedRun(join(scratch, "nothing"), run)).not.toThrow();
  });

  it("never removes a run whose app is still running, and does remove one whose mark is stale", () => {
    const base = join(scratch, "runs");
    for (let i = 0; i < 8; i++) {
      mkdirSync(join(base, `run-${i}`), { recursive: true });
      utimesSync(join(base, `run-${i}`), 1_000 + i, 1_000 + i);
    }
    const unmark = prepare.markRunning(join(base, "run-0"));
    expect(prepare.isRunning(join(base, "run-0"))).toBe(true);
    const finished = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(join(base, "run-1", "exec.pid"), `${finished}\n`);
    expect(prepare.isRunning(join(base, "run-1"))).toBe(false);
    expect(prepare.isRunning(join(base, "run-2"))).toBe(false);

    // Writing a mark touched those folders; put their ages back so run-0 to run-2 are the oldest.
    for (let i = 0; i < 3; i++) utimesSync(join(base, `run-${i}`), 1_000 + i, 1_000 + i);
    prepare.pruneRuns(base, 5);
    expect(existsSync(join(base, "run-0"))).toBe(true);
    expect(existsSync(join(base, "run-1"))).toBe(false);
    expect(existsSync(join(base, "run-2"))).toBe(false);
    unmark();
    expect(prepare.isRunning(join(base, "run-0"))).toBe(false);
  });

  it("keeps the newest five runs and removes the rest", () => {
    const base = join(scratch, "runs");
    for (let i = 0; i < 7; i++) {
      const dir = join(base, `run-${i}`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, 1_000 + i, 1_000 + i);
    }
    const removed = prepare.pruneRuns(base, 5);
    expect(removed.map((dir: string) => dir.split(/[\\/]/).pop()).sort()).toEqual(["run-0", "run-1"]);
    expect(existsSync(join(base, "run-6")) && existsSync(join(base, "run-2"))).toBe(true);
    expect(prepare.pruneRuns(join(scratch, "no-such-folder"))).toEqual([]);
  });
});

describe("rg and fd", () => {
  it("does nothing, and fetches nothing, when this pin's folder is already unpacked", async () => {
    mkdirSync(join(scratch, "build"));
    writeFileSync(join(scratch, "build", "tools.json"), readFileSync(join(root, "build", "tools.json")));
    const pins = JSON.parse(readFileSync(join(root, "build", "tools.json"), "utf8"));
    const folder = prepare.toolsFolder(scratch, "windows-x64", {
      rg: { version: pins.rg.version },
      fd: { version: pins.fd.version },
    });
    mkdirSync(folder, { recursive: true });
    for (const name of ["rg.exe", "fd.exe"]) writeFileSync(join(folder, name), "");
    const lines: string[] = [];
    const result = await prepare.ensureTools({ root: scratch, target: "windows-x64", log: (line: string) => lines.push(line) });
    expect(result.folder).toBe(folder);
    expect(result.versions).toBe(`rg ${pins.rg.version}, fd ${pins.fd.version}`);
    expect(lines).toEqual([]);
  });

  it("names the folder for both versions, so a moved pin gets a new one", () => {
    const folder = prepare.toolsFolder("/r", "linux-x64", { rg: { version: "1.0.0" }, fd: { version: "2.0.0" } });
    expect(folder).toBe(join("/r", ".cache", "dev-tools", "linux-x64", "rg-1.0.0_fd-2.0.0"));
  });
});

describe("dev.mjs as a program", () => {
  const dev = join(skill, "scripts", "dev.mjs");
  const run = (...args: string[]) => spawnSync(process.execPath, [dev, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  it("lists the scenarios", () => {
    const result = run("list");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("pristine:");
  });

  it("prints usage and exits 2 for no command or an unknown one", () => {
    for (const args of [[], ["frobnicate"]]) {
      const result = run(...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage:");
    }
  });

  it("refuses a malformed --env before preparing anything", () => {
    const result = run("run", "pristine", "--env", "nope");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--env needs NAME=VALUE");
  });

  it("refuses a --cwd that is not a folder, or has no value, before preparing anything", () => {
    const gone = run("run", "pristine", "--cwd", join(scratch, "gone"));
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain("is not a folder");
    expect(gone.stdout).toBe("");
    const bare = run("run", "pristine", "--cwd");
    expect(bare.status).toBe(1);
    expect(bare.stderr).toContain("--cwd needs a folder");
  });

  it("opens the app in the run's folder with the agent settings merged and no colour switch from the shell, and with the run's own switch kept", () => {
    const state = join(scratch, "state");
    const work = join(scratch, "work");
    const runDir = join(scratch, "run");
    for (const dir of [state, work, runDir, join(state, "agent")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(state, "agent", "settings.json"), JSON.stringify({ theme: "light", defaultModel: "from-login" }));
    const app = join(scratch, "app.mjs");
    writeFileSync(
      app,
      `import { readFileSync } from "node:fs";
console.log(JSON.stringify({ noColor: process.env.NO_COLOR ?? null, forceColor: process.env.FORCE_COLOR ?? null, kept: process.env.KEPT ?? null, cwd: process.cwd(), settings: JSON.parse(readFileSync(${JSON.stringify(join(state, "agent", "settings.json"))}, "utf8")) }));
`,
    );
    const launch = { node: process.execPath, cli: app, cwd: work, state, agent: { defaultModel: "claude-haiku-5-5", defaultThinkingLevel: "low" }, set: { KEPT: "yes" }, pathAppend: [] };
    writeFileSync(join(runDir, "launch.json"), JSON.stringify(launch));

    const result = spawnSync(process.execPath, [dev, "exec", runDir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "1" } });
    expect(result.status, result.stderr).toBe(0);
    const seen = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    expect(seen.noColor).toBeNull();
    expect(seen.forceColor).toBeNull();
    expect(seen.kept).toBe("yes");
    expect(realpathSync(seen.cwd)).toBe(realpathSync(work));
    expect(seen.settings).toEqual({ theme: "light", defaultModel: "claude-haiku-5-5", defaultThinkingLevel: "low" });

    writeFileSync(join(runDir, "launch.json"), JSON.stringify({ ...launch, set: { NO_COLOR: "1" } }));
    const asked = spawnSync(process.execPath, [dev, "exec", runDir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "" } });
    expect(JSON.parse(asked.stdout.trim().split("\n").at(-1)!).noColor).toBe("1");
  });

  it("opens an older run folder with no agent settings as before", () => {
    const runDir = join(scratch, "old");
    mkdirSync(runDir, { recursive: true });
    const app = join(scratch, "app.mjs");
    writeFileSync(app, "console.log('ok');\n");
    writeFileSync(join(runDir, "launch.json"), JSON.stringify({ node: process.execPath, cli: app, cwd: scratch, set: {}, pathAppend: [] }));
    const result = spawnSync(process.execPath, [dev, "exec", runDir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("ok");
  });

  it("refuses an unknown scenario and names the ones there are", () => {
    const result = run("run", "no-such-scenario");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/unknown scenario "no-such-scenario"; available: .*pristine/);
  });

  it("fails readably, not with a stack trace, for a run folder that is gone", () => {
    const result = run("exec", join(scratch, "gone"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no run folder at");
    expect(result.stderr).not.toContain("    at ");
  });
});

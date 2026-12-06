import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  desiredNpmCommand,
  desiredShellPath,
  ensureManagedSetting,
  tryEnsureManagedSetting,
} from "../../src/host/managed-settings.js";

let tmp: string;
let agentDir: string;
let hostDir: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "managed-"));
  agentDir = join(tmp, "agent");
  hostDir = join(tmp, "host");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const settingsFile = () => join(agentDir, "settings.json");
const readSettings = () => JSON.parse(readFileSync(settingsFile(), "utf8"));
const readRecord = () => JSON.parse(readFileSync(join(hostDir, "managed-settings.json"), "utf8"));
const writeSettings = (text: string) => {
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(settingsFile(), text);
};
const ensure = (key: "npmCommand" | "shellPath", desired: string[] | string | undefined) =>
  ensureManagedSetting({ agentDir, hostDir, key, desired });

const cases: ["npmCommand" | "shellPath", string[] | string, string[] | string][] = [
  ["npmCommand", ["/b/bin/npm"], ["/b2/bin/npm"]],
  ["shellPath", "C:\\g\\bash.exe", "C:\\g2\\bash.exe"],
];

describe.each(cases)("ensureManagedSetting %s", (key, first, second) => {
  it("writes when absent, creating directories and recording it", () => {
    expect(ensure(key, first)).toBe("written");
    expect(readSettings()[key]).toEqual(first);
    expect(readRecord()[key]).toEqual(first);
    expect(readFileSync(settingsFile(), "utf8")).toBe(`${JSON.stringify({ [key]: first }, null, 2)}\n`);
  });

  it("is unchanged when already at the desired value", () => {
    ensure(key, first);
    expect(ensure(key, first)).toBe("unchanged");
  });

  it("rewrites a stale value it owns", () => {
    ensure(key, first);
    expect(ensure(key, second)).toBe("written");
    expect(readSettings()[key]).toEqual(second);
    expect(readRecord()[key]).toEqual(second);
  });

  it("removes its own value when nothing is desired", () => {
    ensure(key, first);
    expect(ensure(key, undefined)).toBe("removed");
    expect(readSettings()[key]).toBeUndefined();
    expect(readRecord()[key]).toBeUndefined();
  });

  it("does nothing when absent and nothing is desired", () => {
    expect(ensure(key, undefined)).toBe("unchanged");
  });

  it("leaves a user-set value alone", () => {
    const user = key === "npmCommand" ? ["pnpm"] : "D:\\bash.exe";
    writeSettings(JSON.stringify({ [key]: user }));
    expect(ensure(key, first)).toBe("user-owned");
    expect(ensure(key, undefined)).toBe("user-owned");
    expect(readSettings()[key]).toEqual(user);
  });

  it("never rewrites an unparseable settings file", () => {
    writeSettings("{ nope");
    expect(ensure(key, first)).toBe("user-owned");
    expect(readFileSync(settingsFile(), "utf8")).toBe("{ nope");
  });

  it("treats a non-object settings file as user-owned", () => {
    writeSettings("[1]");
    expect(ensure(key, first)).toBe("user-owned");
  });

  it("preserves other keys", () => {
    writeSettings(JSON.stringify({ theme: "dark", nested: { a: 1 } }));
    ensure(key, first);
    expect(readSettings()).toMatchObject({ theme: "dark", nested: { a: 1 }, [key]: first });
  });
});

describe("desired values", () => {
  const info = { name: "n", command: "c", version: "1", pi: "1", node: "1", target: "linux-x64" as const, commit: "x" };

  it("uses the build's npm wrapper", () => {
    expect(desiredNpmCommand({ root: "/r", info }, "linux")).toEqual(["/r/bin/npm"]);
    expect(desiredNpmCommand({ root: "C:\\r", info }, "win32")).toEqual(["C:\\r\\node\\npm.cmd"]);
    expect(desiredNpmCommand(undefined, "linux")).toBeUndefined();
  });

  const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)" };
  const portable = "C:\\rad\\git\\bin\\bash.exe";

  it("points shellPath at Portable Git when no system Git exists", () => {
    const exists = (p: string) => p === portable;
    expect(desiredShellPath({ installRoot: "C:\\rad", platform: "win32", env, exists })).toBe(portable);
  });

  it.each(["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"])(
    "yields undefined when a system Git exists (%s)",
    (system) => {
      const exists = (p: string) => p === portable || p === system;
      expect(desiredShellPath({ installRoot: "C:\\rad", platform: "win32", env, exists })).toBeUndefined();
    },
  );

  it("is undefined without Portable Git, off Windows, or without an install root", () => {
    expect(desiredShellPath({ installRoot: "C:\\rad", platform: "win32", env, exists: () => false })).toBeUndefined();
    expect(desiredShellPath({ installRoot: "/rad", platform: "linux", env, exists: () => true })).toBeUndefined();
    expect(desiredShellPath({ installRoot: undefined, platform: "win32", env, exists: () => true })).toBeUndefined();
  });
});

describe("tryEnsureManagedSetting", () => {
  it("passes the outcome through and says nothing when it works", () => {
    const notes: string[] = [];
    expect(tryEnsureManagedSetting({ agentDir, hostDir, key: "npmCommand", desired: ["/b/bin/npm"] }, (line) => notes.push(line))).toBe(
      "written",
    );
    expect(notes).toEqual([]);
  });

  it("reports one line naming the key and the reason when the settings cannot be written, and does not throw", () => {
    // `agent` is a file, so settings.json cannot be created under it.
    writeFileSync(agentDir, "not a folder");
    const notes: string[] = [];
    const outcome = tryEnsureManagedSetting({ agentDir, hostDir, key: "npmCommand", desired: ["/b/bin/npm"] }, (line) =>
      notes.push(line),
    );
    expect(outcome).toBeUndefined();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('"npmCommand"');
    expect(notes[0]).toContain("settings.json");
  });
});

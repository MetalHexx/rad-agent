import { describe, expect, it } from "vitest";
import { findGitBash, readShellPathSetting } from "../../src/host/git-bash.js";

const PF = "C:\\Program Files\\Git\\bin\\bash.exe";
const PF86 = "C:\\Program Files (x86)\\Git\\bin\\bash.exe";
const PORTABLE = "C:\\rad\\git\\bin\\bash.exe";
const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", Path: "C:\\Windows" };
const existsIn = (...paths: string[]) => (p: string) => paths.includes(p);

describe("findGitBash", () => {
  it("accepts an explicit shellPath setting as-is", () => {
    expect(findGitBash({ env, shellPathSetting: "Z:\\mine\\bash.exe", exists: () => false })).toBe("Z:\\mine\\bash.exe");
  });

  it("prefers ProgramFiles, then ProgramFiles(x86), then the install root", () => {
    expect(findGitBash({ env, installRoot: "C:\\rad", exists: existsIn(PF, PF86, PORTABLE) })).toBe(PF);
    expect(findGitBash({ env, installRoot: "C:\\rad", exists: existsIn(PF86, PORTABLE) })).toBe(PF86);
    expect(findGitBash({ env, installRoot: "C:\\rad", exists: existsIn(PORTABLE) })).toBe(PORTABLE);
  });

  it("resolves bash from git.exe's forward-slash, mixed-case GIT_SHELL_PATH", () => {
    const pathEnv = { Path: "C:\\Windows;D:\\Tools\\Git\\cmd" };
    const result = findGitBash({
      env: pathEnv,
      exists: existsIn("D:\\Tools\\Git\\cmd\\git.exe", "D:\\Tools\\Git\\bin\\bash.exe"),
      gitShellPath: () => "D:/Tools/Git/usr/bin/sh.exe",
    });
    expect(result).toBe("D:\\Tools\\Git\\bin\\bash.exe");
  });

  it("matches the sh.exe suffix case-insensitively", () => {
    const result = findGitBash({
      env: { PATH: "D:\\G\\cmd" },
      exists: existsIn("D:\\G\\cmd\\git.exe", "D:\\G\\bin\\bash.exe"),
      gitShellPath: () => "D:/G/USR/BIN/SH.EXE",
    });
    expect(result).toBe("D:\\G\\bin\\bash.exe");
  });

  it("rejects a git whose shell is not under usr/bin or whose bash is missing", () => {
    const base = { env: { PATH: "D:\\G\\cmd" } };
    expect(findGitBash({ ...base, exists: existsIn("D:\\G\\cmd\\git.exe"), gitShellPath: () => "D:/G/other/sh.exe" })).toBeUndefined();
    expect(findGitBash({ ...base, exists: existsIn("D:\\G\\cmd\\git.exe"), gitShellPath: () => "D:/G/usr/bin/sh.exe" })).toBeUndefined();
    expect(findGitBash({ ...base, exists: existsIn("D:\\G\\cmd\\git.exe"), gitShellPath: () => undefined })).toBeUndefined();
  });

  it("never counts a bash.exe found on PATH", () => {
    const wsl = "C:\\Windows\\System32\\bash.exe";
    const alias = "C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe";
    const result = findGitBash({
      env: { Path: "C:\\Windows\\System32;C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps" },
      exists: existsIn(wsl, alias),
      gitShellPath: () => {
        throw new Error("should not be called");
      },
    });
    expect(result).toBeUndefined();
  });
});

describe("readShellPathSetting", () => {
  it("is undefined for a missing file", () => {
    expect(readShellPathSetting("/definitely/not/here/settings.json")).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { openInBrowser } from "../../../src/github/browser.js";
import { neutralCwd, type RunCommand, type RunOptions } from "../../../src/github/run.js";

const URL_OK = "https://github.com/Acme/registry/pull/7";

function opener(code: number | null = 0): { run: RunCommand; calls: Array<{ file: string; args: string[]; opts: RunOptions }> } {
  const calls: Array<{ file: string; args: string[]; opts: RunOptions }> = [];
  const run: RunCommand = async (file, args, opts) => {
    calls.push({ file, args, opts });
    return { code, stdout: "", stderr: "" };
  };
  return { run, calls };
}

describe("openInBrowser", () => {
  it.each([
    ["win32", "rundll32", ["url.dll,FileProtocolHandler", URL_OK]],
    ["darwin", "open", [URL_OK]],
    ["linux", "xdg-open", [URL_OK]],
    ["freebsd", "xdg-open", [URL_OK]],
  ] as const)("on %s runs %s with the url as its own argument, from the neutral folder", async (platform, file, args) => {
    const { run, calls } = opener();
    expect(await openInBrowser(URL_OK, run, platform)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe(file);
    expect(calls[0]!.args).toEqual(args);
    expect(calls[0]!.opts.cwd).toBe(neutralCwd());
  });

  it("is false when the opener fails or is missing", async () => {
    expect(await openInBrowser(URL_OK, opener(1).run, "linux")).toBe(false);
    expect(await openInBrowser(URL_OK, opener(null).run, "linux")).toBe(false);
  });

  it.each([
    "http://github.com/Acme/registry",
    "https://github.com",
    "https://evil.example/https://github.com/",
    "https://github.com.evil.example/x",
    "https://github.com@evil.example/x",
    "https://user:pw@github.com/x",
    "https://github.com:8443/x",
    "https://github.com/x y",
    "https://github.com/x\nhttps://evil.example",
    "file:///C:/Windows/System32/calc.exe",
    "--help",
    "",
  ])("refuses %j without running anything", async (url) => {
    const { run, calls } = opener();
    expect(await openInBrowser(url, run, "win32")).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

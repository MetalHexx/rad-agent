import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TARGETS } from "../../src/layout.js";
import { COOLING_OFF_MS } from "../../scripts/lib/pi-bump-core.mjs";
import { pickToolTarget, versionFromTag, type GitHubRelease } from "../../scripts/lib/tools-bump-core.mjs";
import { fetchReleases, pinTool, repinTools } from "../../scripts/lib/tools-pin.mjs";
import {
  TOOL_IDS,
  TOOL_TRIPLES,
  parseToolsPin,
  toolArchiveName,
  toolBinaryName,
  toolDownloadUrl,
  toolTag,
} from "../../scripts/lib/tools.mjs";

const repoPins = JSON.parse(readFileSync(new URL("../../build/tools.json", import.meta.url), "utf8")) as unknown;

describe("tool archive names", () => {
  it("covers every build target", () => {
    expect(Object.keys(TOOL_TRIPLES).sort()).toEqual([...TARGETS].sort());
  });

  it("names the ripgrep and fd archives for all six targets", () => {
    expect(TARGETS.map((target) => toolArchiveName("rg", "16.0.0", target))).toEqual([
      "ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz",
      "ripgrep-16.0.0-aarch64-unknown-linux-musl.tar.gz",
      "ripgrep-16.0.0-x86_64-apple-darwin.tar.gz",
      "ripgrep-16.0.0-aarch64-apple-darwin.tar.gz",
      "ripgrep-16.0.0-x86_64-pc-windows-msvc.zip",
      "ripgrep-16.0.0-aarch64-pc-windows-msvc.zip",
    ]);
    expect(TARGETS.map((target) => toolArchiveName("fd", "10.5.2", target))).toEqual([
      "fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz",
      "fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz",
      "fd-v10.5.2-x86_64-apple-darwin.tar.gz",
      "fd-v10.5.2-aarch64-apple-darwin.tar.gz",
      "fd-v10.5.2-x86_64-pc-windows-msvc.zip",
      "fd-v10.5.2-aarch64-pc-windows-msvc.zip",
    ]);
  });

  it("builds the download URL from the repository's own tag style", () => {
    expect(toolTag("rg", "16.0.0")).toBe("16.0.0");
    expect(toolTag("fd", "10.5.2")).toBe("v10.5.2");
    expect(toolDownloadUrl("fd", "10.5.2", "fd-v10.5.2-x86_64-apple-darwin.tar.gz")).toBe(
      "https://github.com/sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-x86_64-apple-darwin.tar.gz",
    );
    expect(toolDownloadUrl("rg", "16.0.0", "ripgrep-16.0.0-x86_64-apple-darwin.tar.gz")).toBe(
      "https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-x86_64-apple-darwin.tar.gz",
    );
  });

  it("names the executable, with .exe only on Windows", () => {
    expect(toolBinaryName("rg", "windows-arm64")).toBe("rg.exe");
    expect(toolBinaryName("fd", "linux-x64")).toBe("fd");
  });

  it("rejects an unknown tool or target", () => {
    expect(() => toolArchiveName("sed" as never, "1.0.0", "linux-x64")).toThrow(/unknown tool/);
    expect(() => toolArchiveName("rg", "16.0.0", "plan9-x64")).toThrow(/unsupported target/);
  });
});

describe("build/tools.json", () => {
  it("pins every tool at every target with a SHA-256", () => {
    const pins = parseToolsPin(repoPins);
    for (const tool of TOOL_IDS) {
      for (const target of TARGETS) {
        expect(pins[tool].sha256[toolArchiveName(tool, pins[tool].version, target)]).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });

  it("is refused when a hash is missing, malformed, or belongs to no target", () => {
    const pins = JSON.parse(JSON.stringify(repoPins)) as { rg: { version: string; sha256: Record<string, string> } };
    const [first] = Object.keys(pins.rg.sha256);

    const missing = JSON.parse(JSON.stringify(pins)) as typeof pins;
    delete missing.rg.sha256[first!];
    expect(() => parseToolsPin(missing)).toThrow(/no valid SHA-256/);

    const malformed = JSON.parse(JSON.stringify(pins)) as typeof pins;
    malformed.rg.sha256[first!] = "abc";
    expect(() => parseToolsPin(malformed)).toThrow(/no valid SHA-256/);

    const extra = JSON.parse(JSON.stringify(pins)) as typeof pins;
    extra.rg.sha256["ripgrep-16.0.0-riscv64.tar.gz"] = "a".repeat(64);
    expect(() => parseToolsPin(extra)).toThrow(/no target/);

    const noVersion = JSON.parse(JSON.stringify(pins)) as typeof pins;
    noVersion.rg.version = "latest";
    expect(() => parseToolsPin(noVersion)).toThrow(/exact x\.y\.z/);
  });
});

describe("versionFromTag", () => {
  it("reads both tag styles and nothing else", () => {
    expect(versionFromTag("16.0.0")).toBe("16.0.0");
    expect(versionFromTag("v10.5.2")).toBe("10.5.2");
    expect(versionFromTag("nightly")).toBeUndefined();
    expect(versionFromTag("v10.5.2-rc1")).toBeUndefined();
    expect(versionFromTag(undefined)).toBeUndefined();
  });
});

describe("pickToolTarget", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();

  /** A release of `tool` carrying every target's archive, each with a digest derived from its name. */
  function release(tool: "rg" | "fd", version: string, published: string, extra: Partial<GitHubRelease> = {}): GitHubRelease {
    return {
      tag_name: toolTag(tool, version),
      published_at: published,
      assets: TARGETS.map((target) => {
        const name = toolArchiveName(tool, version, target);
        return { name, digest: `sha256:${createHash("sha256").update(name).digest("hex")}` };
      }),
      ...extra,
    };
  }
  const pick = (tool: "rg" | "fd", current: string, releases: GitHubRelease[]) =>
    pickToolTarget({ tool, current, releases, now });

  it("rejects a release at 71 hours and accepts one at exactly 72", () => {
    expect(COOLING_OFF_MS).toBe(72 * 60 * 60 * 1000);
    expect(pick("rg", "16.0.0", [release("rg", "16.0.1", hoursAgo(71))])).toBeUndefined();
    expect(pick("rg", "16.0.0", [release("rg", "16.0.1", hoursAgo(72))])?.version).toBe("16.0.1");
  });

  it("handles fd's v-prefixed tags", () => {
    expect(pick("fd", "10.5.2", [release("fd", "10.6.0", hoursAgo(100))])?.version).toBe("10.6.0");
  });

  it("returns nothing when no release is newer than the pin", () => {
    expect(pick("rg", "16.0.0", [release("rg", "16.0.0", hoursAgo(500)), release("rg", "15.1.0", hoursAgo(900))])).toBeUndefined();
  });

  it("ranks by version rather than publish order", () => {
    const releases = [release("rg", "16.1.0", hoursAgo(100)), release("rg", "16.0.5", hoursAgo(80))];
    expect(pick("rg", "16.0.0", releases)?.version).toBe("16.1.0");
  });

  it("ignores drafts, prereleases and tags that are not a version", () => {
    const releases = [
      release("rg", "17.0.0", hoursAgo(200), { draft: true }),
      release("rg", "17.0.1", hoursAgo(200), { prerelease: true }),
      { ...release("rg", "17.0.2", hoursAgo(200)), tag_name: "17.0.2-rc1" },
      release("rg", "16.0.2", hoursAgo(200)),
    ];
    expect(pick("rg", "16.0.0", releases)?.version).toBe("16.0.2");
  });

  it("passes over a newer release still missing an archive for one target", () => {
    const incomplete = release("rg", "16.1.0", hoursAgo(100));
    incomplete.assets = incomplete.assets!.filter((asset) => !asset.name.includes("aarch64-pc-windows"));
    expect(pick("rg", "16.0.0", [incomplete, release("rg", "16.0.3", hoursAgo(150))])?.version).toBe("16.0.3");
    expect(pick("rg", "16.0.0", [incomplete])).toBeUndefined();
  });

  it("carries the digests GitHub lists, keyed by archive name", () => {
    const picked = pick("rg", "16.0.0", [release("rg", "16.0.1", hoursAgo(100))])!;
    const name = toolArchiveName("rg", "16.0.1", "windows-x64");
    expect(picked.digests[name]).toBe(createHash("sha256").update(name).digest("hex"));
    expect(Object.keys(picked.digests)).toHaveLength(TARGETS.length);
  });

  it("refuses a current pin that is not an exact version", () => {
    expect(() => pick("rg", "latest", [])).toThrow(/exact stable version/);
  });
});

describe("pinning", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tools-pin-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bodyOf = (url: string) => `archive for ${url}`;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  /** A stand-in for fetch: the GitHub API lists one release per tool; every archive URL serves text derived from it. */
  function fakeFetch(options: { digestFor?: (file: string, url: string) => string | undefined } = {}) {
    const seen: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith("https://api.github.com/repos/")) {
        const tool = url.includes("BurntSushi") ? ("rg" as const) : ("fd" as const);
        const version = tool === "rg" ? "16.0.1" : "10.6.0";
        const assets = TARGETS.map((target) => {
          const name = toolArchiveName(tool, version, target);
          const digest = options.digestFor?.(name, toolDownloadUrl(tool, version, name)) ?? sha(bodyOf(toolDownloadUrl(tool, version, name)));
          return { name, digest: `sha256:${digest}` };
        });
        return Response.json([{ tag_name: toolTag(tool, version), published_at: "2026-01-01T00:00:00Z", assets }]);
      }
      return new Response(bodyOf(url));
    }) as typeof fetch;
    return { impl, seen };
  }

  it("lists a tool's releases from the GitHub API", async () => {
    const { impl, seen } = fakeFetch();
    const releases = await fetchReleases("rg", { token: "t", fetchImpl: impl });
    expect(releases).toHaveLength(1);
    expect(seen[0]).toBe("https://api.github.com/repos/BurntSushi/ripgrep/releases?per_page=30");
  });

  it("downloads every target and records each archive's SHA-256", async () => {
    const { impl } = fakeFetch();
    const pin = await pinTool("rg", "16.0.1", { fetchImpl: impl });
    expect(pin.version).toBe("16.0.1");
    const name = toolArchiveName("rg", "16.0.1", "linux-arm64");
    expect(pin.sha256[name]).toBe(sha(bodyOf(toolDownloadUrl("rg", "16.0.1", name))));
    expect(Object.keys(pin.sha256)).toHaveLength(TARGETS.length);
  });

  it("fails when a download does not match the digest GitHub lists", async () => {
    const { impl } = fakeFetch();
    await expect(pinTool("rg", "16.0.1", { fetchImpl: impl, digests: { [toolArchiveName("rg", "16.0.1", "linux-x64")]: "0".repeat(64) } })).rejects.toThrow(
      /GitHub lists/,
    );
  });

  it("fails on a download error", async () => {
    const failing = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    await expect(pinTool("rg", "16.0.1", { fetchImpl: failing })).rejects.toThrow(/HTTP 404/);
  });

  it("rewrites build/tools.json for the tools named and keeps the others", async () => {
    const file = join(dir, "tools.json");
    writeFileSync(file, readFileSync(new URL("../../build/tools.json", import.meta.url)));
    const before = JSON.parse(readFileSync(file, "utf8")) as { fd: unknown };

    const { impl } = fakeFetch();
    const pins = await repinTools(file, { rg: "16.0.1" }, { fetchImpl: impl });
    const written = JSON.parse(readFileSync(file, "utf8")) as { rg: { version: string }; fd: unknown };
    expect(written.rg.version).toBe("16.0.1");
    expect(written.fd).toEqual(before.fd);
    expect(pins.rg.version).toBe("16.0.1");
    expect(() => parseToolsPin(written)).not.toThrow();
  });

  it("writes nothing when a download fails partway", async () => {
    const file = join(dir, "tools.json");
    const original = readFileSync(new URL("../../build/tools.json", import.meta.url), "utf8");
    writeFileSync(file, original);
    const { impl } = fakeFetch({ digestFor: (name) => (name.includes("apple-darwin") ? "f".repeat(64) : undefined) });
    await expect(repinTools(file, { rg: "16.0.1" }, { fetchImpl: impl })).rejects.toThrow(/GitHub lists/);
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("insists on every tool when there is no file yet", async () => {
    const { impl } = fakeFetch();
    await expect(repinTools(join(dir, "none.json"), { rg: "16.0.1" }, { fetchImpl: impl })).rejects.toThrow(/fd\.version/);
  });
});

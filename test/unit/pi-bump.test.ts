import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { COOLING_OFF_MS, coolingOffCutoff, nextPatch, pickBumpTarget } from "../../scripts/lib/pi-bump-core.mjs";

const now = new Date("2026-12-10T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();

type Input = {
  current?: string;
  versions: string[];
  time: Record<string, string>;
  deprecated?: Record<string, string | undefined>;
};
const pick = ({ current = "1.8.0", deprecated = {}, ...rest }: Input) =>
  pickBumpTarget({ current, deprecated, now, ...rest }) as { version: string; publishedAt: string } | undefined;

describe("pickBumpTarget", () => {
  it("rejects a release at 71 hours and accepts one at exactly 72", () => {
    expect(pick({ versions: ["1.8.0", "1.9.0"], time: { "1.9.0": hoursAgo(71) } })).toBeUndefined();
    expect(pick({ versions: ["1.8.0", "1.9.0"], time: { "1.9.0": hoursAgo(72) } })?.version).toBe("1.9.0");
  });

  it("reports when the chosen version was published", () => {
    expect(pick({ versions: ["1.9.0"], time: { "1.9.0": hoursAgo(100) } })).toEqual({
      version: "1.9.0",
      publishedAt: hoursAgo(100),
    });
  });

  it("chooses the newest of several eligible releases", () => {
    const time = { "1.8.1": hoursAgo(200), "1.9.0": hoursAgo(150), "1.10.0": hoursAgo(100) };
    expect(pick({ versions: ["1.8.0", "1.8.1", "1.9.0", "1.10.0"], time })?.version).toBe("1.10.0");
  });

  it("ranks by semver rather than publish order, so a later backport never wins", () => {
    const time = { "2.0.0": hoursAgo(200), "1.9.5": hoursAgo(100) };
    expect(pick({ versions: ["1.8.0", "2.0.0", "1.9.5"], time })?.version).toBe("2.0.0");
  });

  it("ignores prereleases", () => {
    const time = { "1.9.0-beta.1": hoursAgo(200), "1.9.0": hoursAgo(100) };
    expect(pick({ versions: ["1.9.0-beta.1"], time })).toBeUndefined();
    expect(pick({ versions: ["1.9.0-beta.1", "1.9.0"], time })?.version).toBe("1.9.0");
  });

  it("ignores versions that linger in `time` after being unpublished", () => {
    const time = { "1.9.0": hoursAgo(200), "1.8.1": hoursAgo(100) };
    expect(pick({ versions: ["1.8.0", "1.8.1"], time })?.version).toBe("1.8.1");
  });

  it("falls back to the next eligible version when the newest is deprecated", () => {
    const time = { "1.9.0": hoursAgo(200), "1.10.0": hoursAgo(100) };
    const deprecated = { "1.10.0": "broken release" };
    expect(pick({ versions: ["1.9.0", "1.10.0"], time, deprecated })?.version).toBe("1.9.0");
  });

  it("returns undefined when nothing is newer than the pin", () => {
    const time = { "1.7.0": hoursAgo(500), "1.8.0": hoursAgo(400) };
    expect(pick({ versions: ["1.7.0", "1.8.0"], time })).toBeUndefined();
  });
});

describe("nextPatch", () => {
  it("increments the patch component", () => {
    expect(nextPatch("0.1.3")).toBe("0.1.4");
    expect(nextPatch("1.2.9")).toBe("1.2.10");
  });
});

describe("coolingOffCutoff", () => {
  it("is exactly 72 hours before now, as an ISO string", () => {
    expect(COOLING_OFF_MS).toBe(72 * 60 * 60 * 1000);
    expect(coolingOffCutoff(now)).toBe("2026-12-07T12:00:00.000Z");
  });
});

import { describe, expect, it } from "vitest";
import { compareVersions, isNewerVersion, parseVersion } from "../../../src/update/version.js";

describe("parseVersion", () => {
  it("parses X.Y.Z with an optional leading v and a prerelease", () => {
    expect(parseVersion("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseVersion("v0.10.0-rc.1")).toEqual({ major: 0, minor: 10, patch: 0, prerelease: ["rc", "1"] });
  });

  it("rejects anything else", () => {
    for (const bad of ["", "1.2", "1.2.3.4", "01.2.3", "1.2.3-", "1.2.3-01", "latest", "V1.2.3", " 1.2.3"]) {
      expect(parseVersion(bad), bad).toBeUndefined();
    }
  });
});

describe("compareVersions", () => {
  it("orders by major, minor and patch numerically", () => {
    expect(compareVersions("1.0.0", "2.0.0")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.10", "1.2.9")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  it("ignores a leading v", () => {
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("v1.2.4", "1.2.3")).toBeGreaterThan(0);
  });

  it("puts a prerelease below its release and orders prereleases by semver 2.0", () => {
    const ascending = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ];
    for (let i = 0; i < ascending.length - 1; i++) {
      expect(compareVersions(ascending[i]!, ascending[i + 1]!), `${ascending[i]} < ${ascending[i + 1]}`).toBeLessThan(0);
      expect(compareVersions(ascending[i + 1]!, ascending[i]!)).toBeGreaterThan(0);
    }
  });

  it("ranks the e2e prerelease of a version below that version", () => {
    expect(compareVersions("0.1.0-e2e.1", "0.1.0")).toBeLessThan(0);
  });

  it("throws on invalid input", () => {
    expect(() => compareVersions("nope", "1.0.0")).toThrow();
    expect(() => compareVersions("1.0.0", "1.0")).toThrow();
  });
});

describe("isNewerVersion", () => {
  it("is false for equal, older or invalid candidates", () => {
    expect(isNewerVersion("1.1.0", "1.0.0")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("0.9.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("garbage", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0", "garbage")).toBe(false);
  });
});

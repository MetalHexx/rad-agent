import { describe, expect, it } from "vitest";
import { bumpBullets, planBump } from "../../scripts/lib/bump-plan.mjs";

const pi = { current: "1.8.0", target: "1.9.0", publishedAt: "2026-12-01T00:00:00Z" };
const rg = { current: "16.0.0", target: "16.0.1", publishedAt: "2026-12-02T00:00:00Z" };
const fd = { current: "10.5.2", target: "10.6.0", publishedAt: "2026-12-03T00:00:00Z" };

describe("planBump", () => {
  it("plans nothing when nothing moved", () => {
    expect(planBump({ pi: null, tools: { rg: null, fd: null } })).toBeUndefined();
  });

  it("keeps the established branch and key for a pi-only bump", () => {
    expect(planBump({ pi, tools: { rg: null, fd: null } })).toMatchObject({
      branch: "bump/pi-1.9.0",
      key: "1.9.0",
      title: "Bump pi to 1.9.0",
    });
  });

  it("names a one-tool bump for that tool", () => {
    expect(planBump({ pi: null, tools: { rg, fd: null } })).toMatchObject({
      branch: "bump/tools-rg-16.0.1",
      key: "tools-rg-16.0.1",
      title: "Bump ripgrep to 16.0.1",
    });
  });

  it("names a two-tool bump for both, in a stable order", () => {
    expect(planBump({ pi: null, tools: { fd, rg } })).toMatchObject({
      branch: "bump/tools-rg-16.0.1-fd-10.6.0",
      title: "Bump ripgrep to 16.0.1 and fd to 10.6.0",
    });
  });

  it("carries the tools along with a pi bump, under the pi branch", () => {
    const plan = planBump({ pi, tools: { rg, fd } })!;
    expect(plan.branch).toBe("bump/pi-1.9.0");
    expect(plan.key).toBe("1.9.0");
    expect(plan.title).toBe("Bump pi to 1.9.0, ripgrep to 16.0.1 and fd to 10.6.0");
    expect(plan.lines).toEqual([
      "pi 1.8.0 -> 1.9.0 (published 2026-12-01T00:00:00Z)",
      "ripgrep 16.0.0 -> 16.0.1 (published 2026-12-02T00:00:00Z)",
      "fd 10.5.2 -> 10.6.0 (published 2026-12-03T00:00:00Z)",
    ]);
  });
});

describe("bumpBullets", () => {
  it("says nothing when nothing moved", () => {
    expect(bumpBullets({ pi: null, tools: { rg: null, fd: null } })).toEqual([]);
  });

  it("names the new pi version and the one it replaces", () => {
    expect(bumpBullets({ pi, tools: { rg: null, fd: null } })).toEqual(["**Built on pi 1.9.0:** the agent engine, updated from 1.8.0."]);
  });

  it("names each moved tool by its plain name, in a stable order", () => {
    expect(bumpBullets({ pi: null, tools: { fd, rg } })).toEqual(["**Bundled tools updated:** ripgrep 16.0.1, fd 10.6.0."]);
  });

  it("lists pi first, then the tools", () => {
    expect(bumpBullets({ pi, tools: { rg, fd: null } })).toEqual([
      "**Built on pi 1.9.0:** the agent engine, updated from 1.8.0.",
      "**Bundled tools updated:** ripgrep 16.0.1.",
    ]);
  });
});

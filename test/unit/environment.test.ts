import { describe, expect, it } from "vitest";
import { applyEnvironmentPlan, planPiEnvironment } from "../../src/host/environment.js";
import type { RunningBuild } from "../../src/layout.js";

const info = { name: "n", command: "c", version: "1", pi: "1", node: "1", target: "linux-x64" as const, commit: "x" };
const linuxBuild: RunningBuild = { root: "/opt/rad/versions/1.0.0", info };
const winBuild: RunningBuild = { root: "C:\\rad\\versions\\1.0.0", info };

describe("planPiEnvironment", () => {
  it("overrides an inherited agent dir and sets the pi markers", () => {
    const plan = planPiEnvironment({ env: { PI_CODING_AGENT_DIR: "/home/u/.pi/agent" }, stateDir: "/s", platform: "linux" });
    expect(plan.set.PI_CODING_AGENT_DIR).toBe("/s/agent");
    expect(plan.set).toMatchObject({ PI_SKIP_VERSION_CHECK: "1", PI_CODING_AGENT: "true", AI_AGENT: "pi" });
    expect(plan.set.PI_OFFLINE).toBeUndefined();
  });

  it("unsets personal-pi levers", () => {
    const plan = planPiEnvironment({ env: {}, stateDir: "/s", platform: "linux" });
    expect(plan.unset).toEqual(["PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR", "PI_SELF_UPDATE_COMMAND"]);
  });

  it("leaves PATH alone with no build and no git dir", () => {
    const plan = planPiEnvironment({ env: { PATH: "/usr/bin" }, stateDir: "/s", platform: "linux" });
    expect(plan.set.PATH).toBeUndefined();
  });

  it("appends the build's node and bundled-tools dirs after the existing PATH on POSIX, so a system rg or fd still wins", () => {
    const plan = planPiEnvironment({ env: { PATH: "/usr/bin:/bin" }, stateDir: "/s", platform: "linux", build: linuxBuild });
    expect(plan.set.PATH).toBe("/usr/bin:/bin:/opt/rad/versions/1.0.0/node/bin:/opt/rad/versions/1.0.0/tools");
  });

  it("puts the bundled tools on PATH for a build, so pi finds rg and fd and downloads nothing", () => {
    const plan = planPiEnvironment({ env: {}, stateDir: "/s", platform: "linux", build: linuxBuild });
    expect(plan.set.PATH?.split(":")).toContain("/opt/rad/versions/1.0.0/tools");
  });

  it("does not duplicate entries already on PATH", () => {
    const plan = planPiEnvironment({
      env: { PATH: "/opt/rad/versions/1.0.0/tools:/opt/rad/versions/1.0.0/node/bin:/usr/bin" },
      stateDir: "/s",
      platform: "linux",
      build: linuxBuild,
    });
    expect(plan.set.PATH).toBeUndefined();
  });

  it("uses the Path key and ';' on Windows, appending node, tools then git, case-insensitively deduped", () => {
    const plan = planPiEnvironment({
      env: { Path: "C:\\Windows;C:\\RAD\\VERSIONS\\1.0.0\\NODE" },
      stateDir: "C:\\s",
      platform: "win32",
      build: winBuild,
      gitCmdDir: "C:\\rad\\git\\cmd",
    });
    expect(plan.set.Path).toBe("C:\\Windows;C:\\RAD\\VERSIONS\\1.0.0\\NODE;C:\\rad\\versions\\1.0.0\\tools;C:\\rad\\git\\cmd");
    expect(plan.set.PATH).toBeUndefined();
    expect(plan.set.PI_CODING_AGENT_DIR).toBe("C:\\s\\agent");
  });

  it("applies the plan: sets and unsets", () => {
    const env: NodeJS.ProcessEnv = { PI_PACKAGE_DIR: "/x", KEEP: "1" };
    applyEnvironmentPlan({ set: { A: "b" }, unset: ["PI_PACKAGE_DIR"] }, env);
    expect(env).toEqual({ KEEP: "1", A: "b" });
  });
});

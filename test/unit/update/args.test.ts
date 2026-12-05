import { describe, expect, it } from "vitest";
import { routeArgs } from "../../../src/host/args.js";

describe("routeArgs", () => {
  it("passes everything that is not an update command to pi unchanged", () => {
    for (const argv of [[], ["-p", "hello"], ["install", "npm:x"], ["--offline", "update"], ["list"]]) {
      expect(routeArgs(argv)).toEqual({ kind: "pi", args: argv });
    }
  });

  it("treats a bare update as updating Rad Agent itself", () => {
    expect(routeArgs(["update"])).toEqual({ kind: "self-update", force: false });
    expect(routeArgs(["update", "--force"])).toEqual({ kind: "self-update", force: true });
    expect(routeArgs(["update", "--self"])).toEqual({ kind: "self-update", force: false });
    expect(routeArgs(["update", "self"])).toEqual({ kind: "self-update", force: false });
    expect(routeArgs(["update", "pi", "--force"])).toEqual({ kind: "self-update", force: true });
  });

  it("ignores project-trust flags when only Rad Agent is updated", () => {
    expect(routeArgs(["update", "--approve"])).toEqual({ kind: "self-update", force: false });
  });

  it("updates to a named version, with or without a leading v or a prerelease", () => {
    expect(routeArgs(["update", "0.2.0"])).toEqual({ kind: "self-update", version: "0.2.0", force: false });
    expect(routeArgs(["update", "v0.2.0", "--force"])).toEqual({ kind: "self-update", version: "0.2.0", force: true });
    expect(routeArgs(["update", "0.2.0-e2e.1"])).toEqual({ kind: "self-update", version: "0.2.0-e2e.1", force: false });
  });

  it("rejects a version combined with another target and prints usage", () => {
    for (const extra of [["--extensions"], ["--all"], ["--self"], ["--models"], ["--extension", "npm:x"]]) {
      expect(routeArgs(["update", "0.2.0", ...extra]).kind, extra.join(" ")).toBe("update-help");
    }
    expect(routeArgs(["update", "0.2.0", "--all"])).toMatchObject({ kind: "update-help", error: expect.any(String) });
  });

  it("hands the package half to pi after updating Rad Agent", () => {
    const withPackages = { kind: "self-update", force: false, thenPi: ["update", "--extensions"] };
    expect(routeArgs(["update", "--all"])).toEqual(withPackages);
    expect(routeArgs(["update", "--self", "--extensions"])).toEqual(withPackages);
    expect(routeArgs(["update", "self", "--extensions"])).toEqual(withPackages);
    expect(routeArgs(["update", "pi", "--extensions"])).toEqual(withPackages);
  });

  it("carries the approve flags and --force to the right half", () => {
    expect(routeArgs(["update", "--all", "--no-approve", "--force"])).toEqual({
      kind: "self-update",
      force: true,
      thenPi: ["update", "--extensions", "--no-approve"],
    });
    expect(routeArgs(["update", "--all", "-a"])).toMatchObject({ thenPi: ["update", "--extensions", "--approve"] });
  });

  it("leaves package and catalog updates to pi, command line untouched", () => {
    for (const argv of [
      ["update", "--extensions"],
      ["update", "--extensions", "--approve"],
      ["update", "npm:some-package"],
      ["update", "--extension", "npm:some-package"],
      ["update", "--models"],
    ]) {
      expect(routeArgs(argv), argv.join(" ")).toEqual({ kind: "pi", args: argv });
    }
  });

  it("lifts --agent-dir out of the way and puts it back for pi", () => {
    expect(routeArgs(["--agent-dir", "/x", "update"])).toEqual({ kind: "self-update", force: false });
    expect(routeArgs(["update", "--agent-dir", "/x", "0.2.0"])).toEqual({ kind: "self-update", version: "0.2.0", force: false });
    expect(routeArgs(["--agent-dir", "/x", "update", "--all"])).toEqual({
      kind: "self-update",
      force: false,
      thenPi: ["update", "--extensions", "--agent-dir", "/x"],
    });
    const argv = ["--agent-dir", "/x", "update", "--extensions"];
    expect(routeArgs(argv)).toEqual({ kind: "pi", args: argv });
    const prompt = ["--agent-dir", "/x", "-p", "hi"];
    expect(routeArgs(prompt)).toEqual({ kind: "pi", args: prompt });
  });

  it("does not read update out of the words after --", () => {
    expect(routeArgs(["--", "update"])).toEqual({ kind: "pi", args: ["--", "update"] });
  });

  it("prints Rad Agent's usage for --help and -h", () => {
    expect(routeArgs(["update", "--help"])).toEqual({ kind: "update-help" });
    expect(routeArgs(["update", "-h"])).toEqual({ kind: "update-help" });
    expect(routeArgs(["update", "npm:x", "--help"])).toEqual({ kind: "update-help" });
  });

  it("turns conflicts and unknown options into a usage error", () => {
    for (const argv of [
      ["update", "--all", "--self"],
      ["update", "--all", "--extensions"],
      ["update", "self", "--all"],
      ["update", "--bogus"],
      ["update", "--local"],
      ["update", "a", "b"],
      ["update", "--extension"],
    ]) {
      expect(routeArgs(argv), argv.join(" ")).toMatchObject({ kind: "update-help", error: expect.any(String) });
    }
  });
});

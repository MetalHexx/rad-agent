import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ENV_PREFIX, PRODUCT, envName, releasesBaseUrl, resolveStateDir } from "../../src/product.js";

describe("product", () => {
  it("derives the env prefix and names from the command", () => {
    expect(ENV_PREFIX).toBe("RAD_AGENT");
    expect(envName("HOME")).toBe("RAD_AGENT_HOME");
  });

  it("resolves the state dir from the override when set and non-empty", () => {
    expect(resolveStateDir({ RAD_AGENT_HOME: "some/where" }, "/home/u")).toBe(resolve("some/where"));
  });

  it("falls back to the state dir name under home", () => {
    expect(resolveStateDir({}, "/home/u")).toBe(join("/home/u", PRODUCT.stateDirName));
    expect(resolveStateDir({ RAD_AGENT_HOME: "" }, "/home/u")).toBe(join("/home/u", PRODUCT.stateDirName));
  });

  it("uses the GitHub releases URL unless overridden, trimming trailing slashes", () => {
    expect(releasesBaseUrl({})).toBe(`https://github.com/${PRODUCT.repository}/releases`);
    expect(releasesBaseUrl({ RAD_AGENT_RELEASE_BASE_URL: "http://localhost:8080/x/" })).toBe("http://localhost:8080/x");
  });
});

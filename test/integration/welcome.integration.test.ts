import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPO_ROOT, startRpc } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

/** The compiled welcome module, in the dev build or inside a packaged one. */
function compiledWelcome(): string {
  const buildDir = process.env.RAD_AGENT_BUILD_DIR;
  const dist = buildDir ? join(buildDir, "app", "dist") : join(REPO_ROOT, "dist");
  return pathToFileURL(join(dist, "extensions", "welcome", "index.js")).href;
}

describe("welcome: the no-provider check against real pi", () => {
  let sandbox: Sandbox;
  let stub: StubModel;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
  });

  afterEach(async () => {
    await stub.close();
    await sandbox.dispose();
  });

  /** Starts real pi in RPC mode with a probe that reports `noUsableProvider(ctx)` at session start. */
  async function probe(args: string[]): Promise<{ noUsableProvider: boolean; model: unknown }> {
    const file = join(sandbox.root, "probe.mjs");
    await writeFile(
      file,
      `import { noUsableProvider } from ${JSON.stringify(compiledWelcome())};
export default (pi) => {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.notify("probe:" + JSON.stringify({ noUsableProvider: noUsableProvider(ctx), model: ctx.model ?? null }), "info");
  });
};
`,
    );
    const rpc = startRpc(["--mode", "rpc", "--no-session", "-e", file, ...args], sandbox);
    try {
      const record = await rpc.waitFor(
        (r) => r.type === "extension_ui_request" && r.method === "notify" && String(r.message).startsWith("probe:"),
        60_000,
      );
      return JSON.parse(String(record.message).slice("probe:".length));
    } finally {
      await rpc.close();
    }
  }

  it("is true when nothing is signed in, though pi reports a placeholder model rather than none", async () => {
    const result = await probe([]);
    expect(result.noUsableProvider).toBe(true);
  });

  it("is false once a provider is set up", async () => {
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const result = await probe(["--provider", "stub", "--model", "stub-model"]);
    expect(result.noUsableProvider).toBe(false);
  });
});

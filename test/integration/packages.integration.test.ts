import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PRODUCT_NAME, runOnce, startRpc } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

const networkEnabled = process.env.RAD_AGENT_TEST_NETWORK === "1";
const SKIP_REASON = "set RAD_AGENT_TEST_NETWORK=1 to run; it installs from the npm registry";
const PACKAGE = "@juicesharp/rpiv-ask-user-question";
const TOOL_NAME = "ask_user_question";

describe.skipIf(!networkEnabled)(`packages${networkEnabled ? "" : ` (skipped: ${SKIP_REASON})`}`, () => {
  let sandbox: Sandbox;
  let stub: StubModel;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
  });

  afterEach(async () => {
    await stub.close();
    await sandbox.dispose();
  });

  it("installs, exposes the package's tool alongside the built-in extension, then removes it", async () => {
    const install = await runOnce(["install", `npm:${PACKAGE}@2.16.0`], sandbox);
    expect(install.code, install.stderr).toBe(0);

    const list = await runOnce(["list"], sandbox);
    expect(list.code, list.stderr).toBe(0);
    expect(list.stdout).toContain(PACKAGE);

    const rpc = startRpc(["--mode", "rpc", "--no-session", "--provider", "stub", "--model", "stub-model"], sandbox);
    try {
      const title = await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", 60_000);
      expect(String(title.title).startsWith(PRODUCT_NAME)).toBe(true);

      rpc.send({ id: "p1", type: "prompt", message: "ping" });
      await rpc.waitFor((r) => r.type === "agent_settled", 60_000);
      expect(stub.requests.at(-1)?.toolNames).toContain(TOOL_NAME);
    } finally {
      await rpc.close();
    }

    const remove = await runOnce(["remove", `npm:${PACKAGE}`], sandbox);
    expect(remove.code, remove.stderr).toBe(0);
  });
});

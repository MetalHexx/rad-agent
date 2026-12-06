import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reachedPiDev, startCaptureProxy, proxyEnv, type CaptureProxy } from "../support/capture-proxy.js";
import { PRODUCT_NAME, runOnce, startRpc } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];

describe("host", () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let proxy: CaptureProxy;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
    proxy = await startCaptureProxy();
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    await sandbox.seedPersonalPi();
  });

  afterEach(async () => {
    await Promise.all([stub.close(), proxy.close()]);
    await sandbox.dispose();
  });

  it("answers a print-mode prompt from the stub model without touching ~/.pi or pi.dev", async () => {
    const personalPi = join(sandbox.home, ".pi");
    const before = await sandbox.snapshot(personalPi);

    const result = await runOnce(["-p", "hello", ...STUB_ARGS, "--no-session"], sandbox, proxyEnv(proxy));

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("stub reply: hello");
    expect(existsSync(join(sandbox.stateDir, "agent"))).toBe(true);
    expect(await sandbox.snapshot(personalPi)).toBe(before);
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
  });

  it("loads the built-in extension in RPC mode and serves a prompt", async () => {
    const rpc = startRpc(["--mode", "rpc", "--no-session", ...STUB_ARGS], sandbox, proxyEnv(proxy));
    try {
      const title = await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", 60_000);
      expect(String(title.title).startsWith(PRODUCT_NAME)).toBe(true);

      rpc.send({ id: "p1", type: "prompt", message: "ping" });
      await rpc.waitFor((r) => r.type === "agent_settled", 60_000);

      expect(stub.requests.length).toBeGreaterThan(0);
      expect(JSON.stringify(stub.requests.at(-1)?.messages)).toContain("ping");
      expect(rpc.badLines).toEqual([]);
    } finally {
      await rpc.close();
    }
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
  });

  it("ignores inherited personal-pi environment", async () => {
    const personalPi = join(sandbox.home, ".pi");
    const before = await sandbox.snapshot(personalPi);

    const result = await runOnce(["-p", "hello", ...STUB_ARGS, "--no-session"], sandbox, {
      ...proxyEnv(proxy),
      PI_CODING_AGENT_DIR: join(personalPi, "agent"),
      PI_CODING_AGENT_SESSION_DIR: join(personalPi, "sessions"),
    });

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("stub reply: hello");
    expect(existsSync(join(sandbox.stateDir, "agent"))).toBe(true);
    expect(await sandbox.snapshot(personalPi)).toBe(before);
  });
});

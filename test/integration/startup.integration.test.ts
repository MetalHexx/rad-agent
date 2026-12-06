import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { piBundledCli, radAgentCommand, runCommand } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";

const RUNS = 3;
const MAX_OVERHEAD_MS = 1000;

async function medianMs(command: string[], args: string[], sandbox: Sandbox): Promise<number> {
  const timings: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const started = performance.now();
    const result = await runCommand(command, args, sandbox.env, sandbox.cwd);
    timings.push(performance.now() - started);
    expect(result.code, result.stderr).toBe(0);
  }
  return timings.sort((a, b) => a - b)[Math.floor(RUNS / 2)]!;
}

describe("startup", () => {
  let sandbox: Sandbox;
  beforeAll(async () => {
    sandbox = await createSandbox();
  });
  afterAll(async () => {
    await sandbox.dispose();
  });

  it("adds little to pi's own bundled startup", async () => {
    const pi = await medianMs([process.execPath, piBundledCli()], ["--version"], sandbox);
    const product = await medianMs(radAgentCommand(), ["--version"], sandbox);
    const overhead = product - pi;
    console.log(`--version median of ${RUNS}: pi ${pi.toFixed(0)} ms, product ${product.toFixed(0)} ms, overhead ${overhead.toFixed(0)} ms`);
    expect(overhead).toBeLessThanOrEqual(MAX_OVERHEAD_MS);
  });
});

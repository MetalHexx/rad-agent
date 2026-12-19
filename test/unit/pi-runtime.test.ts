import { describe, expect, it } from "vitest";
import { toRuntime } from "../../src/host/pi-runtime.js";

describe("the runtime built from pi", () => {
  it("has no text kit when pi came from its public entry: the drawing package is then pi's own copy, not ours to set", async () => {
    const runtime = toRuntime({ main: async () => {} }, { bundled: false })!;
    expect(await runtime.textKit({ colour: true })).toBeUndefined();
  });
});

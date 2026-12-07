import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BANNER } from "../../src/tui-components/banner.js";
import { HEADER_HINT } from "../../src/extension/header.js";
import { welcomeMarkerPath } from "../../src/extension/welcome.js";
import { proxyEnv, reachedPiDev, startCaptureProxy, type CaptureProxy } from "../support/capture-proxy.js";
import { mergeEnv, piBundledCli, radAgentCommand } from "../support/rad-agent-process.js";
import { ptyAvailable, startPty, type PtySession } from "../support/pty.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

const runnable = ptyAvailable();
const SKIP_REASON = "needs a pty launcher (`script` on Linux, `python3` on macOS); there is none on Windows";
const STUB_ARGS = ["--provider", "stub", "--model", "stub-model"];
const SETTLE_MS = 5_000;
/** The last line of the welcome window. */
const WELCOME_PROMPT = "Press any key to continue";
/** Text only the welcome has. */
const WELCOME_INTRO = "is a coding agent for the whole team";
/** Typed after the welcome is dismissed; only the editor can echo it. */
const TYPED = "typed-after-welcome";
/** What pi prints when it cannot find rg or fd and goes to fetch them. */
const DOWNLOAD_NOTICE = /(?:fd|ripgrep|rg) not found|Downloading/i;
const MARKER = (sandbox: Sandbox): string => welcomeMarkerPath(sandbox.stateDir);

/** Lets the interactive session run past init, then quits the way a user does: Ctrl+C twice. */
async function quit(pty: PtySession): Promise<void> {
  pty.write("\x03");
  await new Promise((resolve) => setTimeout(resolve, 500));
  pty.write("\x03");
  if (!(await pty.waitForExit(5_000))) pty.kill();
}

describe.skipIf(!runnable)(`tui smoke${runnable ? "" : ` (skipped: ${SKIP_REASON})`}`, () => {
  let sandbox: Sandbox;
  let stub: StubModel;
  let proxy: CaptureProxy;
  let pty: PtySession | undefined;

  beforeEach(async () => {
    sandbox = await createSandbox();
    stub = await startStubModel();
    proxy = await startCaptureProxy();
  });

  afterEach(async () => {
    pty?.kill();
    pty = undefined;
    await Promise.all([stub.close(), proxy.close()]);
    await sandbox.dispose();
  });

  it("shows the welcome once, any key dismisses it, and nothing contacts pi.dev", async () => {
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    const env = mergeEnv(sandbox.env, proxyEnv(proxy));
    pty = startPty([...radAgentCommand(), ...STUB_ARGS], env, sandbox.cwd);

    // The window itself, not the product name: the terminal title carries the name too.
    await pty.waitForOutput(WELCOME_PROMPT, 60_000);
    // The welcome's own words, since the header's banner is on screen too and the art alone would not prove the window drew.
    expect(pty.output()).toContain(WELCOME_INTRO);
    // The header's banner and the welcome's both contain this row, so it cannot say which one drew: the welcome-only
    // line above proves the window, and the second launch proves the header's banner on its own. It is still worth
    // asserting here, because the window is centred and covers the header's lower rows (the versions and the hint),
    // so a banner row is what stays visible. Those lower rows are checked on the second launch.
    expect(pty.output()).toContain(BANNER[0]!.trimEnd());
    expect(existsSync(MARKER(sandbox)), "the marker is written once the window is drawn").toBe(true);

    // While the window is up it takes the keys. One key closes it, and the editor takes the next ones.
    pty.write("x");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    pty.write(TYPED);
    await pty.waitForOutput(TYPED, 15_000);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await quit(pty);
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
    // A packaged build carries rg and fd, so pi has nothing to look for or fetch. (Unpackaged, it still downloads them.)
    if (process.env.RAD_AGENT_BUILD_DIR) expect(pty.output()).not.toMatch(DOWNLOAD_NOTICE);

    // A second launch against the same state folder shows the header, and no welcome.
    pty = startPty([...radAgentCommand(), ...STUB_ARGS], env, sandbox.cwd);
    await pty.waitForOutput(HEADER_HINT, 60_000);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await quit(pty);
    expect(pty.output()).not.toContain(WELCOME_PROMPT);
    expect(pty.output()).not.toContain(WELCOME_INTRO);
    // The header alone: its banner is drawn on every launch.
    expect(pty.output()).toContain(BANNER[0]!.trimEnd());
    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(false);
  });

  it.skipIf(!process.env.RAD_AGENT_BUILD_DIR)("shows an update notice from a cached newer release without any network", async () => {
    await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
    await mkdir(join(sandbox.stateDir, "host"), { recursive: true });
    await mkdir(join(sandbox.stateDir, "builtin"), { recursive: true });
    await writeFile(MARKER(sandbox), "{}");
    const cached = { checkedAt: new Date().toISOString(), latest: { version: "99.0.0", pi: "1.8.0" } };
    await writeFile(join(sandbox.stateDir, "host", "update-check.json"), JSON.stringify(cached));
    const env = mergeEnv(sandbox.env, {
      ...proxyEnv(proxy),
      RAD_AGENT_NO_UPDATE_CHECK: undefined,
      RAD_AGENT_RELEASE_BASE_URL: "https://updates.example.test/releases",
    });
    pty = startPty([...radAgentCommand(), ...STUB_ARGS], env, sandbox.cwd);

    await pty.waitForOutput("99.0.0 is available", 60_000);
    await quit(pty);

    expect(pty.output()).toContain("Run: rad-agent update");
    expect(proxy.hosts, "a fresh cache needs no request").not.toContain("updates.example.test");
  });

  it("positive control: pi's own CLI without the skip flag does reach pi.dev through the proxy", async () => {
    const piAgentDir = join(sandbox.root, "pi-agent");
    await writeStubModelsJson(piAgentDir, stub.port);
    const env = mergeEnv(sandbox.env, { ...proxyEnv(proxy), PI_CODING_AGENT_DIR: piAgentDir });
    pty = startPty([process.execPath, piBundledCli(), ...STUB_ARGS], env, sandbox.cwd);

    const deadline = Date.now() + 30_000;
    while (!reachedPiDev(proxy) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250));
    await quit(pty);

    expect(reachedPiDev(proxy), `proxy saw: ${proxy.hosts.join(", ")}`).toBe(true);
  });
});

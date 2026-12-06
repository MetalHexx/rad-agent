import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLayout, currentTarget, type BuildInfo } from "../../src/layout.js";
import { TOOL_IDS, TOOLS, parseToolsPin, toolBinaryName } from "../../scripts/lib/tools.mjs";
import { PRODUCT_NAME, REPO_ROOT, runCommand, runOnce, startRpc } from "../support/rad-agent-process.js";
import { createSandbox, type Sandbox } from "../support/sandbox.js";
import { startStubModel, writeStubModelsJson, type StubModel } from "../support/stub-model-server.js";

const buildDir = process.env.RAD_AGENT_BUILD_DIR;
const networkEnabled = process.env.RAD_AGENT_TEST_NETWORK === "1";
const PACKAGE = "@juicesharp/rpiv-ask-user-question";
const TOOL_NAME = "ask_user_question";
const PI_PACKAGE = "@earendil-works/pi-coding-agent";

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

/** Only the directories every machine has, so a developer's own Node and npm cannot leak into the run. */
function bareMachinePath(): string {
  if (process.platform !== "win32") return ["/usr/bin", "/bin"].join(delimiter);
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  return [join(systemRoot, "System32"), systemRoot].join(delimiter);
}

function resolvesOnPath(pathValue: string, name: string): boolean {
  const names = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  return pathValue.split(delimiter).some((dir) => names.some((candidate) => existsSync(join(dir, candidate))));
}

describe.skipIf(!buildDir)(`self-contained build${buildDir ? "" : " (skipped: set RAD_AGENT_BUILD_DIR to a packaged build)"}`, () => {
  let sandbox: Sandbox;
  const root = buildDir!;
  const settingsFile = (): string => join(sandbox.stateDir, "agent", "settings.json");

  beforeEach(async () => {
    sandbox = await createSandbox();
  });
  afterEach(async () => {
    await sandbox.dispose();
  });

  it("describes itself in build.json", async () => {
    const info = await readJson<BuildInfo>(join(root, "build.json"));
    const pkg = await readJson<{ version: string; dependencies: Record<string, string> }>(join(REPO_ROOT, "package.json"));
    expect(info.version).toBe(pkg.version);
    expect(info.pi).toBe(pkg.dependencies[PI_PACKAGE]);
    expect(info.target).toBe(currentTarget());
  });

  it("carries rg and fd at the pinned versions, runnable, with their licences", async () => {
    const info = await readJson<BuildInfo>(join(root, "build.json"));
    const pins = parseToolsPin(await readJson<unknown>(join(REPO_ROOT, "build", "tools.json")));
    const target = currentTarget()!;
    const toolsDir = buildLayout.toolsDir(root, process.platform);
    for (const tool of TOOL_IDS) {
      expect(info.tools?.[tool], `build.json records the ${tool} version`).toBe(pins[tool].version);
      const binary = join(toolsDir, toolBinaryName(tool, target));
      expect(existsSync(binary), `${binary} exists`).toBe(true);
      const result = await runCommand([binary], ["--version"], sandbox.env, sandbox.cwd);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout, `${TOOLS[tool].name} reports its pinned version`).toContain(pins[tool].version);
      expect(existsSync(join(toolsDir, "licenses", tool)), `${tool} ships its licence files`).toBe(true);
    }
  });

  it.skipIf(!networkEnabled)(
    `installs a package through its own npm on a bare machine${networkEnabled ? "" : " (skipped: set RAD_AGENT_TEST_NETWORK=1)"}`,
    async (context) => {
      const path = bareMachinePath();
      for (const tool of ["node", "npm"]) {
        if (resolvesOnPath(path, tool)) return context.skip(`${tool} resolves on the bare PATH ${path}`);
      }
      const stub: StubModel = await startStubModel();
      try {
        await writeStubModelsJson(join(sandbox.stateDir, "agent"), stub.port);
        const install = await runOnce(["install", `npm:${PACKAGE}@2.16.0`], sandbox, { PATH: path });
        expect(install.code, install.stderr).toBe(0);

        const settings = await readJson<{ npmCommand?: string[] }>(settingsFile());
        expect(settings.npmCommand).toEqual([buildLayout.npm(root, process.platform)]);

        const rpc = startRpc(["--mode", "rpc", "--no-session", "--provider", "stub", "--model", "stub-model"], sandbox, { PATH: path });
        try {
          const title = await rpc.waitFor((r) => r.type === "extension_ui_request" && r.method === "setTitle", 60_000);
          expect(String(title.title).startsWith(PRODUCT_NAME)).toBe(true);
          rpc.send({ id: "p1", type: "prompt", message: "ping" });
          await rpc.waitFor((r) => r.type === "agent_settled", 60_000);
          expect(stub.requests.at(-1)?.toolNames).toContain(TOOL_NAME);
        } finally {
          await rpc.close();
        }
      } finally {
        await stub.close();
      }
    },
  );

  it("leaves a user-set npmCommand untouched", async () => {
    await mkdir(join(sandbox.stateDir, "agent"), { recursive: true });
    await writeFile(settingsFile(), JSON.stringify({ npmCommand: ["npm"] }));
    const result = await runOnce(["--version"], sandbox);
    expect(result.code, result.stderr).toBe(0);
    const settings = await readJson<{ npmCommand?: string[] }>(settingsFile());
    expect(settings.npmCommand).toEqual(["npm"]);
  });
});

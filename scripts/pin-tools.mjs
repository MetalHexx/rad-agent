import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repinTools } from "./lib/tools-pin.mjs";
import { TOOL_IDS } from "./lib/tools.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const USAGE = `usage: node scripts/pin-tools.mjs ${TOOL_IDS.map((tool) => `[${tool}=<x.y.z>]`).join(" ")}
Downloads each named tool for every target, records the archives' SHA-256 in build/tools.json, and checks each
against the digest GitHub lists. A tool you do not name keeps its pin. The first run must name every tool.`;

async function main(argv) {
  const versions = {};
  for (const arg of argv) {
    const match = /^([a-z]+)=(\d+\.\d+\.\d+)$/.exec(arg);
    if (!match || !TOOL_IDS.includes(match[1])) throw new Error(USAGE);
    versions[match[1]] = match[2];
  }
  if (Object.keys(versions).length === 0) throw new Error(USAGE);
  const pins = await repinTools(join(root, "build", "tools.json"), versions, {
    token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
    log: (line) => console.log(line),
  });
  for (const tool of TOOL_IDS) console.log(`${tool} ${pins[tool].version}`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

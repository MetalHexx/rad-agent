/**
 * Turns what the bump script found (a newer pi, and newer bundled tools) into one plan: the branch, the pull request
 * title and body, and the key a maintainer passes to retry a closed bump. Pure, so the unit tests cover every case.
 */
import { TOOLS, TOOL_IDS } from "./tools.mjs";

/**
 * @param {{
 *   pi: { current: string, target: string, publishedAt: string } | null,
 *   tools: Partial<Record<"rg" | "fd", { current: string, target: string, publishedAt: string } | null>>,
 * }} found
 * @returns {{ branch: string, key: string, title: string, lines: string[] } | undefined}
 */
export function planBump({ pi, tools }) {
  const changed = TOOL_IDS.filter((id) => tools[id]).map((id) => ({ id, ...tools[id] }));
  if (!pi && changed.length === 0) return undefined;

  const parts = [];
  const lines = [];
  if (pi) {
    parts.push(`pi to ${pi.target}`);
    lines.push(`pi ${pi.current} -> ${pi.target} (published ${pi.publishedAt})`);
  }
  for (const tool of changed) {
    parts.push(`${TOOLS[tool.id].name} to ${tool.target}`);
    lines.push(`${TOOLS[tool.id].name} ${tool.current} -> ${tool.target} (published ${tool.publishedAt})`);
  }

  // A pi bump keeps the branch name it has always had; a tools-only bump is named for the tools it moves.
  const key = pi ? pi.target : `tools-${changed.map((tool) => `${tool.id}-${tool.target}`).join("-")}`;
  return { branch: pi ? `bump/pi-${pi.target}` : `bump/${key}`, key, title: `Bump ${joinWords(parts)}`, lines };
}

function joinWords(parts) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * The changelog bullets for the release a bump makes, in the changelog's voice: what a person who updates would notice,
 * not the pins that moved. Takes what `planBump` takes.
 *
 * @param {Parameters<typeof planBump>[0]} found
 * @returns {string[]}
 */
export function bumpBullets({ pi, tools }) {
  const bullets = [];
  if (pi) bullets.push(`**Built on pi ${pi.target}:** the agent engine, updated from ${pi.current}.`);
  const changed = TOOL_IDS.filter((id) => tools[id]).map((id) => `${TOOLS[id].name} ${tools[id].target}`);
  if (changed.length > 0) bullets.push(`**Bundled tools updated:** ${changed.join(", ")}.`);
  return bullets;
}

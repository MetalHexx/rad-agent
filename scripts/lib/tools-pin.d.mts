import type { GitHubRelease } from "./tools-bump-core.mjs";
import type { ToolId, ToolPin, ToolsPin } from "./tools.mjs";

type FetchImpl = typeof fetch;

export function fetchReleases(tool: ToolId, options?: { token?: string; fetchImpl?: FetchImpl }): Promise<GitHubRelease[]>;
export function pinTool(
  tool: ToolId,
  version: string,
  options?: { digests?: Record<string, string>; fetchImpl?: FetchImpl; log?: (line: string) => void },
): Promise<ToolPin>;

export function repinTools(
  file: string,
  versions: Partial<Record<ToolId, string>>,
  options?: { token?: string; fetchImpl?: FetchImpl; log?: (line: string) => void },
): Promise<ToolsPin>;

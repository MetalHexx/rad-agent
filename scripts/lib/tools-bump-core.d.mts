import type { ToolId } from "./tools.mjs";

export interface GitHubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets?: Array<{ name: string; digest?: string }>;
}

export function versionFromTag(tag: string | undefined): string | undefined;
export function pickToolTarget(input: {
  tool: ToolId;
  current: string;
  releases: GitHubRelease[];
  now: Date;
}): { version: string; publishedAt: string; digests: Record<string, string> } | undefined;

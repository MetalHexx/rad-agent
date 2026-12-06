export interface ReleaseAsset {
  target: string;
  file: string;
  sha256: string;
}

export interface ReleaseJsonInput {
  version: string;
  name: string;
  pi: string;
  node: string;
  commit: string;
  assets: ReleaseAsset[];
}

export interface ReleaseJson {
  version: string;
  name: string;
  pi: string;
  node: string;
  commit: string;
  assets: Record<string, { file: string; sha256: string }>;
}

export const APP_FILES: readonly string[];
export function nodeArchiveName(version: string, target: string): string;
export function nodeDownloadUrl(version: string, file: string): string;
export function sha256SumsText(entries: Array<{ file: string; sha256: string }>): string;
export function releaseJson(input: ReleaseJsonInput): ReleaseJson;
export function releaseJsonText(input: ReleaseJsonInput): string;
export function unixLauncher(): string;
export function unixNpmWrapper(): string;
export function windowsLauncher(): string;
export function findPlatformSpecificPackages(lock: {
  packages?: Record<string, { dev?: boolean; os?: unknown; cpu?: unknown; [key: string]: unknown }>;
}): string[];

export type ToolId = "rg" | "fd";

export const TOOL_TRIPLES: Record<string, string>;
export const TOOLS: Record<
  ToolId,
  {
    name: string;
    repo: string;
    tag(version: string): string;
    asset(version: string, triple: string, extension: string): string;
  }
>;
export const TOOL_IDS: ToolId[];
export const LICENSE_FILE: RegExp;

export interface ToolPin {
  version: string;
  /** SHA-256 of each target's archive, keyed by the archive's file name. */
  sha256: Record<string, string>;
}

export type ToolsPin = Record<ToolId, ToolPin>;

export function toolArchiveName(tool: ToolId, version: string, target: string): string;
export function toolTag(tool: ToolId, version: string): string;
export function toolDownloadUrl(tool: ToolId, version: string, file: string): string;
export function toolBinaryName(tool: ToolId, target: string): string;
export function parseToolsPin(value: unknown): ToolsPin;

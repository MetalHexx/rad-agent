export const PI_PACKAGE: string;
export const COOLING_OFF_MS: number;

/** The `[major, minor, patch]` of a stable `x.y.z` version, or undefined for anything else. */
export function parseStable(version: string): [number, number, number] | undefined;
export function compareParsed(a: number[], b: number[]): number;

export interface BumpInput {
  current: string;
  versions: string[];
  time: Record<string, string>;
  now: Date;
}

export function eligibleVersions(input: BumpInput): string[];
export function pickBumpTarget(
  input: BumpInput & { deprecated: Record<string, string | undefined> },
): { version: string; publishedAt: string } | undefined;
export function nextPatch(version: string): string;
export function coolingOffCutoff(now: Date): string;

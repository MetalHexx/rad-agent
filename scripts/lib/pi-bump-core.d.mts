export const PI_PACKAGE: string;
export const COOLING_OFF_MS: number;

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

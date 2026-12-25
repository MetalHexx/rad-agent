export interface ChangelogEntry {
  /** The whole `## ...` line. */
  heading: string;
  /** `Unreleased` or `X.Y.Z`; null for a heading that is neither. */
  version: string | null;
  /** `YYYY-MM-DD`, or null when the heading carries none. */
  date: string | null;
  /** The heading's 1-based line number. */
  line: number;
  /** Everything under the heading up to the next entry, trimmed. */
  body: string;
}

export function parseChangelog(text: string): { lines: string[]; preamble: string; entries: ChangelogEntry[] };

export function entryFor(text: string, version: string): ChangelogEntry | undefined;

export function promote(text: string, version: string, date: string): string;

export function addBumpEntry(text: string, input: { version: string; date: string; bullets: string[] }): string;

export function absolutize(body: string, where: { repo: string; ref: string }): string;

export function anchorsOf(markdown: string): string[];

export function relativeTargets(markdown: string): { target: string; line: number }[];

export function dateOf(now: Date): string;

export function checkChangelog(
  text: string,
  options?: {
    version?: string;
    exists?: (path: string) => boolean;
    anchors?: (path: string) => string[];
  },
): string[];

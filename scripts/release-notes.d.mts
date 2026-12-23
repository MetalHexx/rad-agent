export function renderNotes(input: {
  command?: string;
  version: string;
  pi: string;
  previous?: string;
  /** The version's entry from `CHANGELOG.md`, without its heading. */
  entry: string;
  repo: string;
  /** What relative links and images are pinned to; `v<version>` when omitted. */
  ref?: string;
}): string;

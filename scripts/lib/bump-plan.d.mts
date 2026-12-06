export interface Move {
  current: string;
  target: string;
  publishedAt: string;
}

export interface BumpPlan {
  /** The branch the bump pull request is opened from. */
  branch: string;
  /** What `retry_version` must be to reopen a closed bump: the pi version, or `tools-<tool>-<version>...`. */
  key: string;
  title: string;
  /** One line per component moved. */
  lines: string[];
}

export function planBump(found: {
  pi: Move | null;
  tools: Partial<Record<"rg" | "fd", Move | null>>;
}): BumpPlan | undefined;

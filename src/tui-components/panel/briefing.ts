import { oneLine, wrapMax, type Look } from "./frame.js";
import type { TextKit } from "./text-kit.js";

export type Briefing = { state: "none" } | { state: "writing" } | { state: "ready"; points: string[] } | { state: "failed" };

export const BRIEFING_HEADING = "NEEDS YOUR JUDGMENT";
const MAX_POINTS = 3;

/** What gives way when the terminal is short. */
export interface BriefingFit {
  /** Each point may take two lines; otherwise one. */
  twoLines: boolean;
  /** Up to three points; otherwise the first only, with a line saying how many are left. */
  allPoints: boolean;
}

const WRITING = "Writing the briefing. The document can be read now.";
const FAILED = "The briefing could not be written. The document can be read without it.";

/** The briefing's lines, heading first. `none` has no area at all. */
export function briefingLines(look: Look, kit: TextKit, briefing: Briefing, columns: number, fit: BriefingFit): string[] {
  if (briefing.state === "none") return [];
  const heading = look.bold(look.brand("highlight", BRIEFING_HEADING));
  const linesPerPoint = fit.twoLines ? 2 : 1;
  if (briefing.state !== "ready") return [heading, ...wrapMax(kit, briefing.state === "writing" ? WRITING : FAILED, columns, linesPerPoint).map((line) => look.muted(line))];
  if (briefing.points.length === 0) return [];

  const shown = fit.allPoints ? briefing.points.slice(0, MAX_POINTS) : briefing.points.slice(0, 1);
  const lines = shown.flatMap((point) =>
    wrapMax(kit, point.trim(), columns - 2, linesPerPoint).map((line, index) => `${index === 0 ? "- " : "  "}${line}`),
  );
  const left = briefing.points.length - shown.length;
  if (left > 0) lines.push(oneLine(kit, `and ${left} more${fit.allPoints ? "" : "; make the window taller to read them"}`, columns));
  return [heading, ...lines];
}

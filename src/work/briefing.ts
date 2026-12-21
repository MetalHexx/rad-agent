import { sanitizeText } from "../github/text.js";
import { cleanBlock, dataBlock } from "./text.js";
import { SOMEONE, requestedText } from "./words.js";

/** How many lines of briefing are kept, and how long each may be. */
export const MAX_BRIEF_LINES = 3;
export const MAX_BRIEF_LINE = 200;
/** What the model may write: a few short lines. */
export const BRIEF_MAX_TOKENS = 400;

/** What a briefing is made from. */
export interface Briefed {
  id: string;
  title: string;
  author: string;
  text: string;
  revised: boolean;
  before?: string;
  requestedChanges?: { by: string; text: string };
}

/**
 * The one message asked of the model: the intent as data, and for a revised one the changes that were requested, the
 * text then and the text now. Everything from GitHub sits inside a data block, so none of it can pass for instructions.
 */
export function briefingRequest(item: Briefed): string {
  const parts = [`Prepare the product owner to decide on this work item, asked by ${sanitizeText(item.author || SOMEONE, 100)}.`];
  if (item.revised && item.requestedChanges !== undefined) {
    parts.push(
      `${sanitizeText(item.requestedChanges.by, 100)} requested changes, and it has been revised since.`,
      dataBlock("The changes that were requested", cleanBlock(requestedText(item.requestedChanges.text))),
      dataBlock("The intent as it read when changes were requested", item.before ?? item.text),
      dataBlock("The intent now", item.text),
    );
  } else {
    parts.push(dataBlock("The intent", item.text));
  }
  parts.push(`Answer with at most ${MAX_BRIEF_LINES} lines.`);
  return parts.join("\n\n");
}

const MARKER = /^(?:[-*+\u2022]\s+|\d{1,2}[.)]\s+)/;

/**
 * The lines in a model's answer, read leniently: bullets, numbers and emphasis are dropped, blank lines and lead-ins
 * ending in a colon are skipped, each line is one clean line of at most 200 characters, and three at most are kept.
 */
export function readBriefing(answer: string): string[] {
  const lines: string[] = [];
  for (const raw of answer.split(/\r\n|\r|\n/)) {
    const bare = raw.trim().replace(MARKER, "").replace(/\*\*|__/g, "").trim();
    if (bare === "" || bare.endsWith(":")) continue;
    const line = sanitizeText(bare, MAX_BRIEF_LINE);
    if (line !== "") lines.push(line);
    if (lines.length === MAX_BRIEF_LINES) break;
  }
  return lines;
}

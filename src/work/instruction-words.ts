/**
 * Every sentence about changing the agent's instructions: what the person is asked before text is added, changed or
 * removed, the pull request when the text is the team's, and how it went. ASCII, like `words.ts`.
 */
import { clean } from "../github/text.js";
import type { Topic } from "./instructions.js";
import { cleanBlock } from "./text.js";

/** A topic as a person reads it, after "instructions for". */
const TOPIC_WORDS: Record<Topic, string> = {
  interview: "interviewing",
  intent: "writing intents",
  briefing: "catching people up",
  "request-changes": "requesting changes",
};

/** A change to the text that was added to the standard instructions for a topic. */
export interface LayerChange {
  topic: Topic;
  /** The team's repo when the text is the team's; without one it is the person's own. */
  repo?: string;
  /** The text now. Left out when nothing was added yet. */
  before?: string;
  /** The text it becomes. Left out when it is removed. */
  after?: string;
}

/** What fits the change: text is added where there was none, changed where there was, or removed. */
const pick = <T>(c: LayerChange, o: { add: T; change: T; remove: T }): T => (c.after === undefined ? o.remove : c.before === undefined ? o.add : o.change);

/** What a change does: the title of the team's pull request, and with a question mark that of the confirm. */
export const changeTitle = (c: LayerChange): string =>
  `${pick(c, { add: "Add to", change: "Change", remove: "Remove" })} ${c.repo === undefined ? "your own" : "the team's"} instructions for ${TOPIC_WORDS[c.topic]}`;

/** The most characters of a text a question shows: a dialog doesn't scroll. */
const MOST_SHOWN = 800;

/** A text as a question shows it. Whoever says yes to one that was cut has to know how much they haven't seen. */
function shown(text: string | undefined): string {
  const characters = [...cleanBlock(text ?? "")];
  const left = characters.length - MOST_SHOWN;
  return left <= 0 ? characters.join("") : `${characters.slice(0, MOST_SHOWN).join("").trimEnd()}...\n(${left} more characters are not shown here.)`;
}

/** The confirm's message. `replaces` is whether the team's file takes the place of the standard instructions. */
export function changeMessage(c: LayerChange, replaces: boolean): string {
  const own = c.repo === undefined;
  const standard = replaces ? "The team's instructions replace the standard ones." : "The standard instructions stay.";
  const lines = pick(c, {
    add: [`${standard} This is added for ${own ? "your agent only" : "everyone on the team"}:`, shown(c.after)],
    change: [standard, "Now:", shown(c.before), "After:", shown(c.after)],
    remove: [own ? "Your agent goes back to the standard ones and the team's." : "Agents go back to the standard ones.", "Removed:", shown(c.before)],
  });
  if (c.repo !== undefined) lines.push(`It goes to ${clean(c.repo)} on GitHub for review.`);
  return lines.join("\n");
}

/** What the change does, for the description of the team's pull request. */
export const changeSummary = (c: LayerChange): string => {
  const topic = TOPIC_WORDS[c.topic];
  return pick(c, {
    add: `Adds to what the team's agents are told about ${topic}.`,
    change: `Changes what the team's agents are told about ${topic}.`,
    remove: `Removes what the team added for ${topic}. Agents go back to the standard instructions.`,
  });
};

const TEAM_FOLLOWS = "Done. The team's agents follow this from the next chat they start.";
/** How a change to the team's text reads once it is merged. */
export const teamDone = (c: LayerChange): string =>
  pick(c, {
    add: TEAM_FOLLOWS,
    change: TEAM_FOLLOWS,
    remove: "Done. The team's agents go back to the standard instructions from the next chat they start.",
  });

export const OWN_SAVED = "Saved. Your agent will follow this from the next chat you start.";
export const OWN_REMOVED = "Removed. Your agent will stop following it from the next chat you start.";
export const COULDNT_CHANGE_FILE = "Couldn't change your instructions on disk, so they are as they were.";
export const nothingToRemove = (c: Pick<LayerChange, "topic" | "repo">): string =>
  `${c.repo === undefined ? "The person" : "The team"} has added nothing for ${TOPIC_WORDS[c.topic]}, so there is nothing to remove.`;
/** The team's file is another one than the person was asked about. */
export const changedSinceShown = (topic: Topic): string => `The team's instructions for ${TOPIC_WORDS[topic]} changed since they were shown, so nothing was changed. Read them again first.`;

export const unknownTopic = (topics: readonly string[]): string => `That isn't an instructions topic. The topics are: ${topics.join(", ")}.`;
export const UNKNOWN_LAYER = "The layer is person or team. Nothing was changed.";
export const layerTooLong = (max: number): string => `Instructions can be ${max} characters at most. Nothing was changed.`;
export const BEGINS_WITH_FACTS = "The text can't begin with a block between --- lines: that says how the file is read and is no instruction. Leave the block out. Nothing was changed.";
export const TEXT_OR_REMOVE = "Give the new text or remove what was added, not both. Nothing was changed.";

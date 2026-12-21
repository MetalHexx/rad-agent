/** The only text of the work extension that every request carries: one small tool and one prompt section. */

export const WORK_ITEMS = "work_items";
export const WORK_ITEM = "work_item";

export const WORK_ITEMS_LABEL = "Work items";
export const WORK_ITEMS_DESCRIPTION = "Load tools to write up, find or open intents, or change how you do it.";
/** Exactly this: adding `additionalProperties` alone would take the section and the tool over their ceiling. */
export const WORK_ITEMS_PARAMETERS = { type: "object", properties: {} } as const;

/** Someone who asks for it has said what they want, so nothing is asked first. */
const asksFor = (who: string): string => `If this ${who} asks to write up a team idea, use work_items at once.`;
/** "Otherwise" keeps this from someone who did ask: a small model asked them which it was all the same. */
const OTHERWISE = "Otherwise: if they mention one, offer once; if it could be an idea or a job to build, ask which first.";

/**
 * The section for the session, from what was last seen of the person. The role only words this text: every decision
 * checks the role again. The offer is made here and nowhere else.
 */
export function awarenessText(o: { connected: boolean; productOwner: boolean }): string {
  if (!o.connected) return `No team is connected yet. ${asksFor("person")}`;
  return `${asksFor(o.productOwner ? "product owner" : "person")} ${OTHERWISE}`;
}

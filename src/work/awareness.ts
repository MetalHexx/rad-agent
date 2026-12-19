/** The only text of the work extension that every request carries: one small tool and one prompt section. */

export const WORK_ITEMS = "work_items";
export const WORK_ITEM = "work_item";

export const WORK_ITEMS_LABEL = "Work items";
export const WORK_ITEMS_DESCRIPTION = "Load tools to start, find or open work items.";
/** Exactly this: adding `additionalProperties` alone would take the section and the tool over their ceiling. */
export const WORK_ITEMS_PARAMETERS = { type: "object", properties: {} } as const;

const TEAM = "The team writes ideas up as work items in a shared repo.";
const OFFER = "something for the team to consider, offer once to start one with work_items. Just do coding requests.";

/**
 * The section for the session, from what was last seen of the person. The role only words this text: every decision
 * checks the role again. The offer is made here and nowhere else.
 */
export function awarenessText(o: { connected: boolean; productOwner: boolean }): string {
  if (!o.connected) return "Ideas for a team can be written up as work items with work_items. No team is connected yet.";
  return o.productOwner ? `${TEAM} This person is a product owner. If they raise ${OFFER}` : `${TEAM} If this person raises ${OFFER}`;
}

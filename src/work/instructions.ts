/**
 * What the agent is told to do with work items: the default instructions that ship with the product, the lowest of the
 * three layers, and what goes with an item the person hands over.
 */
import { nextOnceRevised, type ItemDetail } from "./item.js";
import { sameLogin, type HandedOver } from "./state.js";
import { clean } from "./text.js";

export type Topic = "interview" | "intent" | "briefing" | "request-changes";

export const TOPICS: readonly Topic[] = ["interview", "intent", "briefing", "request-changes"];

export const isTopic = (value: string): value is Topic => (TOPICS as readonly string[]).includes(value);

export const DEFAULTS: Record<Topic, string> = {
  interview:
    "You are helping someone write down an idea for their team as a work item. Interview them: ask one question at a time and keep the questions few. " +
    "Find out the problem, who it affects, the limits (time, money, rules, what must not change) and what success looks like. " +
    "When they describe a solution, ask what problem it solves. Don't suggest solutions, don't invent facts and don't ask for what they already said. " +
    "Stop asking when you could write it down without guessing. Then write it up as the intent instructions say, show it and ask whether it reads right. " +
    "When they agree, save it with work_item (action save). What happens to it next is the product owners' decision, made in /work.",
  intent:
    "Write the intent in plain words and in the person's meaning, under these headings: Problem, Outcome, Who and what it affects, Limits, Left out, Open questions. " +
    "Say only what the person told you: never invent facts, numbers, names or dates. Put what is not known under Open questions. " +
    "Keep it short enough to read in a minute, and give it a short title that says what it is about. " +
    "Name domains only from the product areas you were given, if any.",
  briefing:
    "Catch this person up on the work item. Read all of it first: the text, the changes that were requested, what changed since, and the history. " +
    "Then tell them in a few short sentences or bullets: where it stands and what is being asked for; what matters most now; " +
    "what needs their own judgment, such as a choice, a risk, a gap or a claim worth checking; and what you would do next, and why. " +
    "Fit it to who they are: a product owner decides on it, the person who asked for it may have changes to make, and anyone else can only comment. " +
    "Take the discussion as a whole: don't retell it comment by comment, and don't repeat the text, which they have just seen. " +
    "If changes were requested and it was revised since, say which were answered and which were not. If nothing needs their judgment, say so. " +
    "Use plain words and people's names, and stay under 150 words. You only recommend: the choice is theirs, with the buttons in /work.",
  "request-changes":
    "Turn what the person says is wrong into clear changes the author can act on: one thing to change in each, in the person's meaning and not yours. " +
    "If they haven't said what is wrong, ask. Keep their words and tone where you can: don't soften or harden them, and add no changes they didn't ask for. " +
    "Show the changes, then send them with work_item (action request_changes).",
};

/** Who the person is to the item: whether they asked for it, and whether they decide on it. */
function whoTheyAre(item: ItemDetail): string {
  const { login, productOwner } = item.team;
  const [person, author] = [clean(login), clean(item.author)];
  if (sameLogin(item.author, login)) return `${person} asked for it${productOwner ? " and is a product owner" : ""}.`;
  return productOwner ? `${person} is a product owner, and ${author} asked for it.` : `${person} neither asked for it nor decides on it; ${author} asked for it.`;
}

/** How a revision is saved, and which button takes it further then; without one nothing is said of it. */
function savingWords(item: ItemDetail): string {
  const save = "Show the new text and ask whether it reads right. Save it only after they say yes, with work_item (action save, with this id).";
  switch (nextOnceRevised(item)) {
    case "submit":
      return `${save} Saving doesn't send it to anyone: the panel opens again and they choose Submit there.`;
    case "accept":
      return `${save} Saving doesn't accept it: the panel opens again and they choose Accept there.`;
    default:
      return save;
  }
}

/** What the agent is told to do with an item the person handed over. It goes between the item itself and the instructions it names. */
export function handOverText(what: HandedOver, item: ItemDetail): string {
  const [person, author] = [clean(item.team.login), clean(item.author)];
  switch (what) {
    case "ask":
      return (
        `${person} chose Ask Agent on this work item. ${whoTheyAre(item)} Speak first: catch them up as the instructions below say. ` +
        "After that, answer their questions from what is above, and say so when it doesn't hold the answer. Nothing you say is posted to GitHub."
      );
    case "request-changes":
      return (
        `${person} wants to request changes on this work item, which ${author} asked for. Ask what needs to change unless they have said. ` +
        "Write it up as the instructions below say, show it, and when they agree send it with work_item (action request_changes). " +
        `That shows it to them once more on screen for a yes before ${author} sees anything.`
      );
    case "revise": {
      const todo =
        item.requestedChanges === undefined
          ? `Nobody has requested changes to it, so don't talk about any. Say "Here it is. What would you like to change?" and change only what they ask for.`
          : `Show them the changes ${clean(item.requestedChanges.by)} asked for, then work through them together and leave the rest of the text alone.`;
      return `${person} wants to revise this work item. ${todo} ${savingWords(item)}`;
    }
  }
}

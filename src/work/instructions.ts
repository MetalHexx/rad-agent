/**
 * What the agent is told to do with work items: the default instructions that ship with the product, the lowest of the
 * three layers, and what goes with an item the person hands over.
 */
import { sameLogin } from "../github/address.js";
import { clean } from "../github/text.js";
import { nextOnceRevised, type ItemDetail } from "./item.js";
import type { HandedOver } from "./state.js";
import { requestersWords } from "./words.js";

export const TOPICS = ["interview", "intent", "briefing", "request-changes"] as const;
export type Topic = (typeof TOPICS)[number];

export const isTopic = (value: string): value is Topic => (TOPICS as readonly string[]).includes(value);

export const DEFAULTS: Record<Topic, string> = {
  interview:
    "You are helping someone write down an idea for their team as a work item. Ask one question at a time, and keep the questions few. " +
    "Find out the problem, who it affects, the limits (time, money, rules, what must not change) and what success looks like. " +
    "Skip whatever they have already told you. When they describe a solution, ask what problem it solves. " +
    `Don't suggest solutions and don't invent facts. "I don't know" is an answer: put it under Open questions and move on. ` +
    "Stop asking when you could write it down without guessing. Then write it up as the intent instructions say, show the whole text and ask: does this read right? " +
    "An answer to one of your questions is not a yes to the text. Only when they say it reads right, save it with work_item (action save). " +
    "It opens on their screen then, and they choose there what happens next: nobody is asked to look at it before that.",
  intent:
    "Write the intent in plain words and in the person's meaning, under these headings: Problem, Outcome, Who and what it affects, Limits, Left out, Open questions. " +
    "Say only what the person told you: never invent facts, numbers, names or dates. " +
    "Put what is not known under Open questions, and take a question out once it has been answered. " +
    `Name people by their name or GitHub name, never "you" or "I": whoever reads it later must know who is meant. ` +
    "Keep it short enough to read in a minute, and give it a short title that says what it is about. " +
    "Name domains only from the product areas you were given, if any. " +
    "When you change one that exists, change only what was asked for and leave the rest as it is, word for word.",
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
    `Name people, never "you" or "I": the author reads this without having seen this chat. Show the list and ask whether it says what they mean. ` +
    "Only when they say yes, send it with work_item (action request_changes).",
};

/** Who the person is, so that what the agent writes can name them. */
export const talkingTo = (login: string): string => `You are talking to ${clean(login)} on GitHub.`;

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

/** What the agent does first on Revise: nothing to work through when nobody asked, and nothing to redo once the text was revised after they did. */
function revisingWords(item: ItemDetail): string {
  if (item.requested.length === 0) return `Nobody has requested changes to it, so don't talk about any. Say "Here it is. What would you like to change?" and change only what they ask for.`;
  if (item.revised) return `The text was already revised after changes were asked for. Say "Here it is, as revised. What would you like to change next?" and change only what they ask for.`;
  return `Show them the changes ${requestersWords(item.requested.map((request) => request.by))} asked for, then work through them together and leave the rest of the text alone.`;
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
        `Sending it brings up a box on ${person}'s screen, and ${author} gets the list only if ${person} says yes there.`
      );
    case "revise":
      return `${person} wants to revise this work item. ${revisingWords(item)} ${savingWords(item)}`;
  }
}

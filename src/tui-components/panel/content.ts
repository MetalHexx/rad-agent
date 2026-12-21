/**
 * What a panel shows, as data: it says what each piece is and how it is meant, never how it is drawn. The panel cleans
 * nothing, so whoever fills this in has already made text from elsewhere safe.
 */

/** What a colour stands for. The words always say it too. */
export type Tone = "plain" | "quiet" | "info" | "warn" | "good";

export interface Span {
  text: string;
  tone?: Tone;
  bold?: boolean;
}

export interface Line {
  /** Drawn before the text, such as a number or a sign. When the text wraps, it hangs under the text and not under this. */
  marker?: Span;
  spans: readonly Span[];
  /** Columns the whole line is moved in by. */
  indent?: number;
}

/** A piece of the body. The panel puts the space between them. */
export type Block =
  | { kind: "heading"; text: string }
  | { kind: "lines"; lines: readonly Line[] }
  /** Someone's text. `asSource`: shown as it was written, which the panel decides (`markdown.ts`). */
  | { kind: "markdown"; text: string; asSource?: true }
  | { kind: "rule" };

export interface Field {
  label: string;
  value: string;
  tone?: Tone;
}

/** One sentence about what just happened, or what is left to do. */
export interface Message {
  tone: "info" | "warn";
  text: string;
}

export interface PanelContent {
  /** What the thing shown is, in a word. */
  kind: string;
  title: string;
  fields: readonly Field[];
  message?: Message;
  body: readonly Block[];
}

/** What a message starts with, so its tone can be told without colour. */
export const MESSAGE_MARKS: Record<Message["tone"], string> = { info: ">", warn: "!" };

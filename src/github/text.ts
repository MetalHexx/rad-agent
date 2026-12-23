/**
 * How text from GitHub, a registry or a working folder is made safe to show the agent. All of it is untrusted: shown
 * only after sanitizing, and a path only whole or not at all.
 */

/**
 * What is never seen on a screen and still read by a model: control (Cc) and format (Cf: bidi overrides, zero-width and
 * tag characters) characters, and the ones Unicode says to draw as nothing, such as variation selectors and fillers.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const UNSAFE_PATH = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029<>"]/u;
const MAX_PATH = 200;
const MAX_NAME = 100;

/** A longer text with its line breaks made `\n` and nothing invisible left in it but those and tabs. */
export function withoutInvisible(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(INVISIBLE, (char) => (char === "\n" || char === "\t" ? char : ""));
}

/**
 * Makes a string one short, inert line: whitespace collapsed to single spaces, control characters removed, `<` and `>`
 * turned into parentheses and `"` into `'`, then capped at `max` characters with a trailing `...`.
 */
export function sanitizeText(s: string, max: number): string {
  const text = s
    .replace(/\s/g, " ")
    .replace(INVISIBLE, "")
    .replace(/ {2,}/g, " ")
    .replace(/</g, "(")
    .replace(/>/g, ")")
    .replace(/"/g, "'")
    .trim();
  const characters = [...text];
  if (characters.length <= max) return text;
  const ellipsis = "...".slice(0, Math.max(0, max));
  return characters.slice(0, max - ellipsis.length).join("").trimEnd() + ellipsis;
}

/** A name, an id, a role or another short value, for a sentence: one clean line. */
export const clean = (text: string): string => sanitizeText(text, MAX_NAME);

/** `sanitizeText`, in double quotes. The sanitizer removes `"`, so the value cannot close its own quotes. */
export function quoteText(s: string, max: number): string {
  return `"${sanitizeText(s, max)}"`;
}

/**
 * A path from the working folder, or `undefined` when it cannot be shown whole. A path is never truncated or
 * altered, because the agent may act on it; one with a control character, `<`, `>` or `"`, or longer than 200
 * characters, is left out of the text instead.
 */
export function safeDisplayPath(p: string): string | undefined {
  return p.length > 0 && p.length <= MAX_PATH && !UNSAFE_PATH.test(p) ? p : undefined;
}

/**
 * How text from GitHub, a registry or a working folder is made safe to show the agent. All of it is untrusted: shown
 * only after sanitizing, and a path only whole or not at all.
 */

/** Control (Cc) and format (Cf: bidi overrides, zero-width and tag characters) characters, which are never shown. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
const UNSAFE_PATH = /[\p{Cc}\p{Cf}\u2028\u2029<>"]/u;
const MAX_PATH = 200;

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

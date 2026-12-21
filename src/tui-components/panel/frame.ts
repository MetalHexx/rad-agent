import type { Look } from "./look.js";
import type { TextKit } from "./text-kit.js";

/** Blank columns between the frame's sides and the text. */
const PADDING = 2;

/** The columns a framed panel has for its text. */
export const innerColumns = (boxWidth: number): number => boxWidth - 2 - 2 * PADDING;

/** One line: the text, or its start with `...` when it is too long. */
export function oneLine(kit: TextKit, text: string, columns: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (kit.width(flat) <= columns) return flat;
  return columns <= 3 ? kit.cut(flat, columns) : `${kit.cut(flat, columns - 3)}...`;
}

export const padTo = (kit: TextKit, text: string, columns: number): string =>
  `${text}${" ".repeat(Math.max(0, columns - kit.width(text)))}`;

/** A row of the panel with nothing around it: cut or padded to exactly `columns`, and filled. */
export const filledRow = (look: Look, kit: TextKit, text: string, columns: number): string => look.fill(padTo(kit, kit.cut(text, columns), columns));

/** A row between the frame's sides. */
export function framedRow(look: Look, kit: TextKit, text: string, boxWidth: number): string {
  const inner = innerColumns(boxWidth);
  const [side, padding] = [look.edge("│"), " ".repeat(PADDING)];
  return look.fill(`${side}${padding}${padTo(kit, kit.cut(text, inner), inner)}${padding}${side}`);
}

/** The frame's top edge, with `kind` set into it. */
export function topEdge(look: Look, kit: TextKit, kind: string, boxWidth: number): string {
  const label = kind.trim() === "" ? "" : ` ${oneLine(kit, kind, boxWidth - 6)} `;
  const line = "─".repeat(boxWidth - 3 - kit.width(label));
  return look.fill(`${look.edge("╭─")}${look.kind(label)}${look.edge(`${line}╮`)}`);
}

export const bottomEdge = (look: Look, boxWidth: number): string => look.fill(look.edge(`╰${"─".repeat(boxWidth - 2)}╯`));

/** A line across the text, with a quiet word set into it near its right end when there is one. */
export function rule(look: Look, columns: number, word = ""): string {
  if (word === "") return look.edge("─".repeat(columns));
  const label = ` ${word} `;
  const tail = 2;
  return `${look.edge("─".repeat(columns - label.length - tail))}${look.tone("quiet", label)}${look.edge("─".repeat(tail))}`;
}

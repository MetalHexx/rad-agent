import type { BrandRole, Painter } from "../brand.js";
import type { TextKit } from "./text-kit.js";

/** How the panel styles text. Under `paint.mode === "none"` every function returns its text untouched, bold included. */
export interface Look {
  brand(role: BrandRole, text: string): string;
  bold(text: string): string;
  /** The title, in pi's own bold. */
  title(text: string): string;
  /** Secondary text, in pi's own grey. */
  muted(text: string): string;
  dim(text: string): string;
}

export function createLook(paint: Painter, theme: { fg(color: string, text: string): string; bold(text: string): string }): Look {
  const plain = paint.mode === "none";
  return {
    brand: (role, text) => paint.fg(role, text),
    bold: (text) => (plain ? text : paint.bold(text)),
    title: (text) => (plain ? text : theme.bold(text)),
    muted: (text) => (plain ? text : theme.fg("muted", text)),
    dim: (text) => (plain ? text : theme.fg("dim", text)),
  };
}

/** One line: the text, or its start with `...` when it is too long. */
export function oneLine(kit: TextKit, text: string, columns: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (kit.width(flat) <= columns) return flat;
  return columns <= 3 ? kit.cut(flat, columns) : `${kit.cut(flat, columns - 3)}...`;
}

/** The lines of `text` wrapped to `columns`, at most `max` of them; when more would follow, the last one ends in `...`. */
export function wrapMax(kit: TextKit, text: string, columns: number, max: number): string[] {
  const lines = kit.wrap(text, columns);
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), oneLine(kit, lines.slice(max - 1).join(" "), columns)];
}

export const padTo = (kit: TextKit, text: string, columns: number): string =>
  `${text}${" ".repeat(Math.max(0, columns - kit.width(text)))}`;

/** The frame's top edge, with `kind` set into it. */
export function topEdge(look: Look, kit: TextKit, kind: string, boxWidth: number): string {
  const label = kind.trim() === "" ? "" : ` ${oneLine(kit, kind, boxWidth - 6)} `;
  const fill = "─".repeat(Math.max(0, boxWidth - 3 - kit.width(label)));
  return `${look.brand("secondary", "╭─")}${label === "" ? "" : look.bold(look.brand("accent", label))}${look.brand("secondary", `${fill}╮`)}`;
}

export const bottomEdge = (look: Look, boxWidth: number): string => look.brand("secondary", `╰${"─".repeat(boxWidth - 2)}╯`);

/** A line between the frame's sides, padded to fill the box so nothing behind it shows through. */
export function framedRow(look: Look, kit: TextKit, text: string, boxWidth: number): string {
  const side = look.brand("secondary", "│");
  const inner = boxWidth - 4;
  return `${side} ${padTo(kit, kit.cut(text, inner), inner)} ${side}`;
}

import type { TextKit } from "./text-kit.js";

export type ScrollKey = "up" | "down" | "page-up" | "page-down" | "top" | "bottom";

export interface DocumentView {
  /** The whole document drawn at `columns`, once per width until `invalidate`. */
  lines(columns: number): readonly string[];
  /** The `rows` lines in view, and which way there is more. */
  show(columns: number, rows: number): { lines: readonly string[]; above: boolean; below: boolean };
  scroll(key: ScrollKey): void;
  invalidate(): void;
}

/** The document and its scroll position. The text is drawn as given: whoever passes it has already made it safe. */
export function createDocumentView(kit: TextKit, source: string): DocumentView {
  let cached: { columns: number; lines: readonly string[] } | undefined;
  let offset = 0;
  let viewport = 1;
  const lines = (columns: number): readonly string[] => {
    if (cached?.columns !== columns) cached = { columns, lines: kit.markdown(source, columns) };
    return cached.lines;
  };
  const furthest = (): number => Math.max(0, (cached?.lines.length ?? 0) - viewport);
  return {
    lines,
    show(columns, rows) {
      const all = lines(columns);
      viewport = Math.max(1, rows);
      offset = Math.min(Math.max(0, offset), furthest());
      return { lines: all.slice(offset, offset + viewport), above: offset > 0, below: offset + viewport < all.length };
    },
    scroll(key) {
      const page = Math.max(1, viewport - 1);
      const target = { up: offset - 1, down: offset + 1, "page-up": offset - page, "page-down": offset + page, top: 0, bottom: 0 }[key];
      // "bottom" may arrive before the first draw, when the length is not known: the next draw settles it.
      offset = key === "bottom" ? Number.MAX_SAFE_INTEGER : Math.min(Math.max(0, target), furthest());
    },
    invalidate() {
      cached = undefined;
    },
  };
}

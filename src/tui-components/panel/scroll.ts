export type ScrollKey = "up" | "down" | "page-up" | "page-down" | "top" | "bottom";

export interface Scroll {
  /**
   * The `rows` of `lines` in view, and which way there is more. The first `lead` lines are there in some layouts and not
   * in others, so the place in the text below them is kept when they come or go, and when the text is wrapped anew.
   */
  show(lines: readonly string[], rows: number, lead: number): { lines: readonly string[]; above: boolean; below: boolean };
  move(key: ScrollKey): void;
}

/** A place in some lines that are longer than their window. */
export function createScroll(): Scroll {
  let offset = 0;
  let atEnd = false;
  let last = { total: 0, lead: 0, rows: 1 };

  /** The same place after the lines changed: the top stays the top and the end the end; in between it is as far into the text as it was. */
  function settle(now: typeof last): void {
    const furthest = Math.max(0, now.total - now.rows);
    if (offset > 0 && (now.total !== last.total || now.lead !== last.lead)) {
      const into = (offset - last.lead) / Math.max(1, last.total - last.lead);
      offset = Math.max(0, now.lead + Math.round(into * (now.total - now.lead)));
    }
    offset = atEnd ? furthest : Math.min(offset, furthest);
    last = now;
  }

  return {
    show(lines, rows, lead) {
      settle({ total: lines.length, lead, rows });
      return { lines: lines.slice(offset, offset + rows), above: offset > 0, below: offset + rows < lines.length };
    },
    move(key) {
      const furthest = Math.max(0, last.total - last.rows);
      const page = Math.max(1, last.rows - 1);
      const step = { up: -1, down: 1, "page-up": -page, "page-down": page, top: -offset, bottom: furthest - offset }[key];
      offset = Math.min(Math.max(0, offset + step), furthest);
      // "bottom" may come before the first draw, when the length is not known yet: the next draw settles it.
      atEnd = key === "bottom" || (offset > 0 && offset === furthest);
    },
  };
}

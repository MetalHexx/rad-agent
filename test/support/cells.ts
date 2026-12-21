/** One character of a painted line, with the colours a terminal would draw it in. "" is the terminal's own colour. */
export interface Cell {
  char: string;
  fg: string;
  bg: string;
  bold: boolean;
}

/** What a terminal makes of a line's colour codes: the characters, each with the colours it ends up in. */
export function cellsOf(line: string): Cell[] {
  const cells: Cell[] = [];
  let [fg, bg, bold] = ["", "", false];
  for (const part of line.split(/(\u001b\[[\d;]*m)/)) {
    const codes = /^\u001b\[([\d;]*)m$/.exec(part)?.[1]?.split(";");
    if (codes === undefined) {
      cells.push(...[...part].map((char) => ({ char, fg, bg, bold })));
      continue;
    }
    while (codes.length > 0) {
      const code = Number(codes.shift());
      if (code === 0) [fg, bg, bold] = ["", "", false];
      else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code === 39) fg = "";
      else if (code === 49) bg = "";
      else if (code === 38 || code === 48) {
        const colour = codes.splice(0, codes[0] === "5" ? 2 : 4).join(";");
        if (code === 38) fg = colour;
        else bg = colour;
      }
    }
  }
  return cells;
}

import type { Block } from "./content.js";
import { rule } from "./frame.js";
import { drawLine } from "./lines.js";
import type { Look } from "./look.js";
import { drawMarkdown } from "./markdown.js";
import type { TextKit } from "./text-kit.js";

function drawBlock(look: Look, kit: TextKit, block: Block, columns: number): string[] {
  switch (block.kind) {
    case "heading":
      return drawLine(look, kit, { spans: [{ text: block.text, bold: true }] }, columns);
    case "lines":
      return block.lines.flatMap((line) => drawLine(look, kit, line, columns));
    case "markdown":
      return drawMarkdown(look, kit, block.text, columns);
    case "rule":
      return [rule(look, columns)];
  }
}

/** The blank lines between two blocks: a heading belongs to what follows it, and a new section stands further off. */
function gapBetween(above: Block, below: Block): number {
  if (above.kind === "rule" || below.kind === "rule" || above.kind === "heading") return 1;
  return below.kind === "heading" || below.kind === "markdown" ? 2 : 1;
}

/** The blocks as painted lines, every one at most `columns` wide. A block with nothing to draw takes no space either. */
export function drawBody(look: Look, kit: TextKit, blocks: readonly Block[], columns: number): string[] {
  const parts: string[][] = [];
  let above: Block | undefined;
  for (const block of blocks) {
    const drawn = drawBlock(look, kit, block, columns);
    if (drawn.length === 0) continue;
    if (above !== undefined) parts.push(new Array<string>(gapBetween(above, block)).fill(""));
    parts.push(drawn);
    above = block;
  }
  return parts.flat();
}

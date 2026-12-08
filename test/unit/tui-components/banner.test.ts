import { describe, expect, it } from "vitest";
import { BANNER, BANNER_FOR, BANNER_WIDTH, bannerFits, renderBanner } from "../../../src/tui-components/banner.js";
import { createPainter } from "../../../src/tui-components/brand.js";
import { stripAnsi } from "../extensions/fake-pi.js";

describe("bannerFits", () => {
  it("needs the product to have the name the art spells", () => {
    expect(bannerFits(BANNER_FOR, 200)).toBe(true);
    expect(bannerFits("Other Agent", 200)).toBe(false);
  });

  it("needs the whole art to fit the width, not a cut-off part of it", () => {
    expect(bannerFits(BANNER_FOR, BANNER_WIDTH)).toBe(true);
    expect(bannerFits(BANNER_FOR, BANNER_WIDTH - 1)).toBe(false);
    expect(bannerFits(BANNER_FOR, 0)).toBe(false);
  });
});

describe("renderBanner", () => {
  it("is the six rows of art, each padded to the banner's width", () => {
    const rows = renderBanner(createPainter("none"));
    expect(rows).toHaveLength(BANNER.length);
    for (const [i, row] of rows.entries()) expect(row).toBe(BANNER[i]!.padEnd(BANNER_WIDTH));
  });

  it("indents every row", () => {
    const rows = renderBanner(createPainter("none"), 3).map(stripAnsi);
    for (const [i, row] of rows.entries()) expect(row).toBe(`   ${BANNER[i]!.padEnd(BANNER_WIDTH)}`);
  });

  it("fades from the brand's accent at the top to its highlight at the bottom", () => {
    const rows = renderBanner(createPainter("truecolor"));
    expect(rows[0]).toContain("38;2;230;63;240");
    expect(rows.at(-1)).toContain("38;2;46;230;255");
    expect(rows.map(stripAnsi)).toEqual(renderBanner(createPainter("none")));
  });

  it("has no colour in it at all with no colour support", () => {
    expect(renderBanner(createPainter("none")).join("\n")).not.toContain("\u001b");
  });
});

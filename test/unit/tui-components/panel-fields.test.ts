import { describe, expect, it } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import type { Field } from "../../../src/tui-components/panel/index.js";
import { drawFields } from "../../../src/tui-components/panel/fields.js";
import { createLook } from "../../../src/tui-components/panel/look.js";
import { PLAIN_KIT } from "../../../src/tui-components/panel/text-kit.js";

const plain = createLook(createPainter("none"));
const draw = (fields: Field[], columns: number): string[] => drawFields(plain, PLAIN_KIT, fields, columns).map((line) => line.trimEnd());

const STATUS = { label: "Status", value: "Draft" };
const STARTED = { label: "Started", value: "2026-12-16" };
const ASKED = { label: "Asked by", value: "erin-ng (you)" };

describe("the panel's fields", () => {
  it("fill two columns row by row, with the labels lined up in each", () => {
    expect(draw([STATUS, STARTED, ASKED], 64)).toEqual([
      "Status    Draft                  Started   2026-12-16",
      "Asked by  erin-ng (you)",
    ]);
  });

  it("are one column when there is no room for two", () => {
    expect(draw([STATUS, STARTED, ASKED], 63)).toEqual(["Status    Draft", "Started   2026-12-16", "Asked by  erin-ng (you)"]);
  });

  it("give a value too long for its half a row of its own, where it wraps under itself, and keep the order", () => {
    const domains = { label: "Domains", value: "billing, claims, invoices, onboarding, payments and everything else there is" };
    expect(draw([STATUS, domains, STARTED, ASKED], 64)).toEqual([
      "Status    Draft",
      "Domains   billing, claims, invoices, onboarding, payments and",
      "          everything else there is",
      "Started   2026-12-16             Asked by  erin-ng (you)",
    ]);
  });

  it("never cut a value, whatever its length and at any width", () => {
    const value = `${"word ".repeat(60)}${"x".repeat(150)} \u65e5\u672c\u8a9e`;
    for (const columns of [1, 5, 28, 34, 63, 64, 94]) {
      const lines = draw([STATUS, { label: "Note", value }], columns);
      expect(lines.join("").replace(/\s/g, ""), `${columns} columns`).toContain(value.replace(/\s/g, ""));
      if (columns > 2) expect(Math.max(...lines.map((line) => PLAIN_KIT.width(line))), `${columns} columns`).toBeLessThanOrEqual(columns);
    }
  });

  it("don't let one long label push the other values away from theirs", () => {
    const long = { label: "Reviewed by the security team", value: "yes" };
    expect(draw([STATUS, long, STARTED], 94)).toEqual(["Status   Draft", "Reviewed by the security team  yes", "Started  2026-12-16"]);
    expect(draw([long], 34)).toEqual(["Reviewed by the security team", "  yes"]);
  });

  it("are quiet but for the values, and bold only where the tone says something", () => {
    const paint = createPainter("truecolor");
    const [line] = drawFields(createLook(paint), PLAIN_KIT, [{ ...STATUS, tone: "warn" }, STARTED], 94);
    expect(line).toContain(paint.quiet("Status   "));
    expect(line).toContain(paint.bold(paint.fg("accent", "Draft")));
    expect(line).toContain(paint.fg("text", "2026-12-16"));
    expect(line).not.toContain(paint.bold(paint.fg("text", "2026-12-16")));
  });

  it("are nothing when there are none", () => {
    expect(draw([], 94)).toEqual([]);
  });
});

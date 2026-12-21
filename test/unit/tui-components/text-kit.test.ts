import { describe, expect, it } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import { createLook } from "../../../src/tui-components/panel/look.js";
import { PLAIN_KIT } from "../../../src/tui-components/panel/text-kit.js";

const RED = "\u001b[31m";
const RESET = "\u001b[39m";

describe("PLAIN_KIT", () => {
  describe("width", () => {
    it("ignores colour codes", () => {
      expect(PLAIN_KIT.width(`${RED}hello${RESET}`)).toBe(5);
    });

    it("counts CJK, Hangul, full-width and emoji as two columns", () => {
      expect(PLAIN_KIT.width("日本語")).toBe(6);
      expect(PLAIN_KIT.width("한글")).toBe(4);
      expect(PLAIN_KIT.width("ＡＢ")).toBe(4);
      expect(PLAIN_KIT.width("🚀")).toBe(2);
    });

    it("counts combining marks as none", () => {
      expect(PLAIN_KIT.width("e\u0301")).toBe(1);
    });
  });

  describe("cut", () => {
    it("keeps the text when it fits", () => {
      expect(PLAIN_KIT.cut("hello", 5)).toBe("hello");
    });

    it("cuts to the columns and keeps colour codes whole, including the closing one", () => {
      const cut = PLAIN_KIT.cut(`${RED}hello world${RESET}`, 5);
      expect(cut).toBe(`${RED}hello${RESET}`);
    });

    it("never splits a wide character", () => {
      const cut = PLAIN_KIT.cut("日本語", 5);
      expect(cut).toBe("日本");
      expect(PLAIN_KIT.width(cut)).toBeLessThanOrEqual(5);
    });

    it("gives nothing for no room", () => {
      expect(PLAIN_KIT.cut("abc", 0)).toBe("");
    });
  });

  describe("wrap", () => {
    it("wraps at words and keeps every line within the columns", () => {
      const lines = PLAIN_KIT.wrap("the quick brown fox jumps over the lazy dog", 12);
      expect(lines).toEqual(["the quick", "brown fox", "jumps over", "the lazy dog"]);
    });

    it("splits a word longer than a line, wide characters included, and always advances", () => {
      const lines = PLAIN_KIT.wrap("日本語日本語 abcdefghij", 5);
      expect(lines.every((line) => PLAIN_KIT.width(line) <= 5)).toBe(true);
      expect(lines.join("").replace(/\s/g, "")).toBe("日本語日本語abcdefghij");
      expect(PLAIN_KIT.wrap("日", 1)).toEqual(["日"]);
    });

    it("keeps blank lines between paragraphs", () => {
      expect(PLAIN_KIT.wrap("one\n\ntwo", 10)).toEqual(["one", "", "two"]);
    });
  });

  describe("markdown", () => {
    const styles = createLook(createPainter("none")).markdown;

    it("shows the source as written, every line within the columns", () => {
      const lines = PLAIN_KIT.markdown("# Heading\n\n- a list item that is rather long indeed\n\n[link](https://example.com/x)", 40, styles);
      expect(lines[0]).toBe("# Heading");
      expect(lines.every((line) => PLAIN_KIT.width(line) <= 40)).toBe(true);
      expect(lines.join("\n")).toContain("https://example.com/x");
    });

    it("keeps the indentation of a line that fits", () => {
      expect(PLAIN_KIT.markdown("    code", 20, styles)).toEqual(["    code"]);
    });
  });
});

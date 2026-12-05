import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { main, renderTemplate } from "../../scripts/render.mjs";

const product = { name: "Acme", command: "acme-cli", stateDirName: ".acme", repository: "o/acme" };

describe("renderTemplate", () => {
  it("substitutes placeholders from the product", () => {
    const out = renderTemplate("{{name}} {{command}} {{stateDirName}} {{repository}} {{envPrefix}}\n{{installShUrl}}", product, "t");
    expect(out).toBe("Acme acme-cli .acme o/acme ACME_CLI\nhttps://github.com/o/acme/releases/latest/download/install.sh");
  });

  it("names the template and line for an unknown placeholder", () => {
    expect(() => renderTemplate("ok\n{{nope}}", product, "templates/x.tmpl")).toThrow("templates/x.tmpl:2");
  });

  it("normalizes line endings to LF", () => {
    expect(renderTemplate("a\r\nb", product, "t")).toBe("a\nb");
  });
});

describe("render --check", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "render-"));
    mkdirSync(join(dir, "templates"));
    writeFileSync(join(dir, "product.json"), JSON.stringify(product));
    writeFileSync(join(dir, "templates", "README.md.tmpl"), "# {{name}}\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("renders only templates that exist and writes LF", () => {
    expect(main([], dir)).toEqual([]);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# Acme\n");
  });

  it("reports drift without writing, and is clean after rendering", () => {
    writeFileSync(join(dir, "README.md"), "stale\n");
    expect(main(["--check"], dir)).toEqual(["README.md"]);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("stale\n");
    main([], dir);
    expect(main(["--check"], dir)).toEqual([]);
  });
});

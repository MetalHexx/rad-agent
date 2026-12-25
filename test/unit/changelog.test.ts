import { describe, expect, it } from "vitest";
import {
  absolutize,
  addBumpEntry,
  anchorsOf,
  checkChangelog,
  dateOf,
  entryFor,
  parseChangelog,
  promote,
  relativeTargets,
} from "../../scripts/lib/changelog.mjs";

/** Fixtures only: the repo's own CHANGELOG.md is checked by `npm run changelog:check`, never asserted on here. */
const entry = (lines: string[]) => lines.join("\n");

const HEAD = ["# Changelog", "", "Changes you notice.", ""];

const WAITING = entry([
  ...HEAD,
  "## [Unreleased]",
  "",
  "**Headline.**",
  "",
  "### Added",
  "",
  "- **Waiting:** a feature that has not shipped.",
  "",
  "## [1.0.0] - 2026-01-01",
  "",
  "### Added",
  "",
  "- **First:** the first release.",
  "",
]);

const EMPTY = entry([...HEAD, "## [Unreleased]", "", "## [1.0.0] - 2026-01-01", "", "### Added", "", "- **First:** it.", ""]);

describe("parseChangelog", () => {
  it("lists the entries in file order with their version, date and trimmed body", () => {
    const { entries } = parseChangelog(WAITING);
    expect(entries.map((e) => e.version)).toEqual(["Unreleased", "1.0.0"]);
    expect(entries[1]).toMatchObject({ date: "2026-01-01", body: "### Added\n\n- **First:** the first release." });
    expect(entries[0].date).toBeNull();
  });

  it("ignores a ## line inside a code fence", () => {
    const text = entry([...HEAD, "## [Unreleased]", "", "```md", "## [9.9.9] - 2026-01-01", "```", ""]);
    expect(parseChangelog(text).entries).toHaveLength(1);
  });

  it("reads Windows line endings", () => {
    expect(parseChangelog(WAITING.replace(/\n/g, "\r\n")).entries).toHaveLength(2);
  });
});

describe("entryFor", () => {
  it("returns the body of a version's entry, and undefined for a version with none", () => {
    expect(entryFor(WAITING, "1.0.0")?.body).toContain("**First:** the first release.");
    expect(entryFor(WAITING, "2.0.0")).toBeUndefined();
  });
});

describe("promote", () => {
  it("dates the waiting entry and leaves an empty Unreleased above it", () => {
    const out = promote(WAITING, "1.1.0", "2026-02-01");
    expect(out).toContain("## [Unreleased]\n\n## [1.1.0] - 2026-02-01\n\n**Headline.**");
    expect(entryFor(out, "1.1.0")?.body).toContain("**Waiting:** a feature that has not shipped.");
    expect(entryFor(out, "Unreleased")?.body).toBe("");
    expect(entryFor(out, "1.0.0")?.body).toBe(entryFor(WAITING, "1.0.0")?.body);
  });

  it("refuses when nothing waits under Unreleased", () => {
    expect(() => promote(EMPTY, "1.1.0", "2026-02-01")).toThrow(/nothing is waiting/i);
  });

  it("refuses a version that already has an entry", () => {
    expect(() => promote(WAITING, "1.0.0", "2026-02-01")).toThrow(/already has an entry for 1\.0\.0/);
  });

  it("refuses a version or date that is not well formed", () => {
    expect(() => promote(WAITING, "v1.1", "2026-02-01")).toThrow(/version/i);
    expect(() => promote(WAITING, "1.1.0", "2026-02-30")).toThrow(/date/i);
    expect(() => promote(WAITING, "1.1.0", "Feb 1")).toThrow(/date/i);
  });
});

describe("addBumpEntry", () => {
  const bullets = ["**Built on pi 1.9.0:** the agent engine.", "**Bundled tools updated:** ripgrep 16.0.1."];

  it("writes a new dated entry of its own when nothing waits", () => {
    const out = addBumpEntry(EMPTY, { version: "1.0.1", date: "2026-02-02", bullets });
    expect(out).toContain(
      "## [Unreleased]\n\n## [1.0.1] - 2026-02-02\n\n### Changed\n\n- **Built on pi 1.9.0:** the agent engine.\n- **Bundled tools updated:** ripgrep 16.0.1.\n\n## [1.0.0]",
    );
  });

  it("dates what was waiting into the bump's release and adds its bullets under Changed", () => {
    const out = addBumpEntry(WAITING, { version: "1.1.0", date: "2026-02-02", bullets });
    const body = entryFor(out, "1.1.0")!.body;
    expect(body).toContain("**Waiting:** a feature that has not shipped.");
    expect(body.endsWith("### Changed\n\n- **Built on pi 1.9.0:** the agent engine.\n- **Bundled tools updated:** ripgrep 16.0.1.")).toBe(true);
    expect(entryFor(out, "Unreleased")?.body).toBe("");
  });

  it("adds to a Changed section that is already waiting", () => {
    const text = entry([...HEAD, "## [Unreleased]", "", "### Changed", "", "- **Kept:** one.", "", "### Removed", "", "- **Gone:** two.", ""]);
    const body = entryFor(addBumpEntry(text, { version: "1.1.0", date: "2026-02-02", bullets: ["**New:** three."] }), "1.1.0")!.body;
    expect(body).toBe("### Changed\n\n- **Kept:** one.\n- **New:** three.\n\n### Removed\n\n- **Gone:** two.");
  });

  it("puts a new Changed section before Fixed and Removed", () => {
    const text = entry([...HEAD, "## [Unreleased]", "", "### Added", "", "- **A:** one.", "", "### Fixed", "", "- **F:** two.", ""]);
    const body = entryFor(addBumpEntry(text, { version: "1.1.0", date: "2026-02-02", bullets: ["**New:** three."] }), "1.1.0")!.body;
    expect(body).toBe("### Added\n\n- **A:** one.\n\n### Changed\n\n- **New:** three.\n\n### Fixed\n\n- **F:** two.");
  });

  it("refuses a version that already has an entry, or no bullets", () => {
    expect(() => addBumpEntry(EMPTY, { version: "1.0.0", date: "2026-02-02", bullets })).toThrow(/already has an entry/);
    expect(() => addBumpEntry(EMPTY, { version: "1.0.1", date: "2026-02-02", bullets: [] })).toThrow(/bullet/i);
  });

  it("writes an entry the checker accepts", () => {
    const out = addBumpEntry(WAITING, { version: "1.1.0", date: "2026-02-02", bullets });
    expect(checkChangelog(out, { version: "1.1.0" })).toEqual([]);
  });
});

describe("absolutize", () => {
  const where = { repo: "o/acme", ref: "v1.2.0" };

  it("points a relative link at the file as it stood at the tag", () => {
    expect(absolutize("[Teams](README.md#teams) and [docs](docs/settings.md)", where)).toBe(
      "[Teams](https://github.com/o/acme/blob/v1.2.0/README.md#teams) and [docs](https://github.com/o/acme/blob/v1.2.0/docs/settings.md)",
    );
  });

  it("points a markdown or html image at the raw file at the tag", () => {
    expect(absolutize("![alt](assets/a.png)", where)).toBe("![alt](https://raw.githubusercontent.com/o/acme/v1.2.0/assets/a.png)");
    expect(absolutize('<img src="./assets/a.png" width="720">', where)).toBe(
      '<img src="https://raw.githubusercontent.com/o/acme/v1.2.0/assets/a.png" width="720">',
    );
  });

  it("leaves absolute links and bare anchors alone", () => {
    const text = "[a](https://example.com/x) [b](mailto:a@b.c) [c](#here)";
    expect(absolutize(text, where)).toBe(text);
  });

  it("leaves a code fence alone", () => {
    const text = "```md\n[a](README.md)\n```";
    expect(absolutize(text, where)).toBe(text);
  });
});

describe("anchorsOf", () => {
  it("makes GitHub's anchors, numbering repeats", () => {
    const md = ["# Title", "## Teams and work items", "## `/work` panel!", "## Same", "## Same", "```", "## not a heading", "```"].join("\n");
    expect(anchorsOf(md)).toEqual(["title", "teams-and-work-items", "work-panel", "same", "same-1"]);
  });
});

describe("relativeTargets", () => {
  it("finds links, images, linked images and HTML ones, with their lines, and leaves out web addresses and code fences", () => {
    const text = '[a](docs/a.md#b) ![i](i.png)\n[![badge](https://x.test/b.svg)](LICENSE)\n<img src="c.png"> [w](https://x.test)\n```\n[no](no.md)\n```';
    expect(relativeTargets(text)).toEqual([
      { target: "docs/a.md#b", line: 1 },
      { target: "i.png", line: 1 },
      { target: "LICENSE", line: 2 },
      { target: "c.png", line: 3 },
    ]);
  });
});

describe("dateOf", () => {
  it("formats a date as year-month-day", () => {
    expect(dateOf(new Date(2026, 11, 5, 12))).toBe("2026-12-05");
  });
});

describe("checkChangelog", () => {
  const files: Record<string, string | null> = {
    "README.md": "# Readme\n\n## Teams and work items\n",
    "assets/a.png": null,
  };
  const links = {
    exists: (path: string) => path in files,
    anchors: (path: string) => anchorsOf(files[path] ?? ""),
  };
  const check = (text: string, options = {}) => checkChangelog(text, { ...links, ...options });
  const withBody = (body: string[]) => entry([...HEAD, "## [Unreleased]", "", "## [1.0.0] - 2026-01-01", "", ...body, ""]);

  it("accepts a well-formed changelog whose version has a dated entry", () => {
    expect(check(EMPTY, { version: "1.0.0" })).toEqual([]);
    expect(check(WAITING)).toEqual([]);
  });

  it("wants the title first and Unreleased as the first entry", () => {
    expect(check(EMPTY.replace("# Changelog", "# Notes")).join("\n")).toMatch(/# Changelog/);
    expect(check(EMPTY.replace("## [Unreleased]\n\n", "")).join("\n")).toMatch(/\[Unreleased\]/);
  });

  it("wants dated headings, real dates and versions that go down", () => {
    expect(check(EMPTY.replace("## [1.0.0] - 2026-01-01", "## [1.0.0]")).join("\n")).toMatch(/line 7.*\[X\.Y\.Z\] - YYYY-MM-DD/);
    expect(check(EMPTY.replace("2026-01-01", "2026-13-01")).join("\n")).toMatch(/date/);
    const wrongOrder = entry([...HEAD, "## [Unreleased]", "", "## [1.0.0] - 2026-01-01", "", "- a", "", "## [1.1.0] - 2026-02-01", "", "- b", ""]);
    expect(check(wrongOrder).join("\n")).toMatch(/1\.1\.0.*older|go down/);
  });

  it("allows only Added, Changed, Fixed and Removed, once each and in that order", () => {
    expect(check(withBody(["### Features", "", "- a"])).join("\n")).toMatch(/Features/);
    expect(check(withBody(["### Fixed", "", "- a", "", "### Added", "", "- b"])).join("\n")).toMatch(/order/);
    expect(check(withBody(["### Added", "", "- a", "", "### Added", "", "- b"])).join("\n")).toMatch(/twice|more than once/);
  });

  it("wants plain ASCII, naming the line", () => {
    expect(check(withBody(["### Added", "", "- caf\u00e9"])).join("\n")).toMatch(/line 11.*U\+00E9/);
  });

  it("wants every relative link and image to reach a file, and an anchor to reach a heading", () => {
    expect(check(withBody(["- [ok](README.md#teams-and-work-items) ![i](assets/a.png) <img src=\"assets/a.png\">"])).join("")).toBe("");
    expect(check(withBody(["- [gone](docs/missing.md)"])).join("\n")).toMatch(/docs\/missing\.md/);
    expect(check(withBody(["- [gone](README.md#nope)"])).join("\n")).toMatch(/README\.md#nope/);
    expect(check(withBody(['- <img src="assets/missing.png">'])).join("\n")).toMatch(/assets\/missing\.png/);
    expect(check(withBody(["- [here](#there)"])).join("\n")).toMatch(/#there/);
  });

  it("skips link checks when it is not told how to look at files", () => {
    expect(checkChangelog(withBody(["- [gone](docs/missing.md)"]), {})).toEqual([]);
  });

  it("wants the release's version to have a dated entry with bullets", () => {
    expect(check(EMPTY, { version: "2.0.0" }).join("\n")).toMatch(/no entry for 2\.0\.0/i);
    expect(check(WAITING, { version: "1.1.0" }).join("\n")).toMatch(/promote 1\.1\.0/);
    expect(check(withBody(["Only words."]), { version: "1.0.0" }).join("\n")).toMatch(/no bullets/i);
  });
});

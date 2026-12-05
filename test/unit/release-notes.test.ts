import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { renderNotes } from "../../scripts/release-notes.mjs";

const base = { name: "Acme", command: "acme", version: "1.2.0", pi: "1.8.0", repo: "o/acme" };

describe("renderNotes", () => {
  it("names the pinned pi version, lists the changes, and points at the checksums", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", commits: ["- add a thing (abc1234)", "- fix a bug (def5678)"] });
    expect(notes).toContain("Pins pi **1.8.0**");
    expect(notes).toContain("https://github.com/earendil-works/pi");
    expect(notes).toContain("- add a thing (abc1234)\n- fix a bug (def5678)");
    expect(notes).toContain("SHA256SUMS");
    expect(notes).toContain("https://github.com/o/acme/releases/latest/download/install.sh");
  });

  it("gives a rollback command naming the previous version without its tag prefix", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", commits: [] });
    expect(notes).toContain("acme update 1.1.0");
    expect(notes).not.toContain("acme update v1.1.0");
  });

  it("handles a first release with no previous tag", () => {
    const notes = renderNotes({ ...base, previous: undefined, commits: [] });
    expect(notes).toContain("Pins pi **1.8.0**");
    expect(notes).toContain("nothing to roll back to");
    expect(notes).toContain("Initial release.");
    expect(notes).not.toContain("acme update 1");
  });

  it("says so when there are no changes", () => {
    expect(renderNotes({ ...base, previous: "v1.1.0", commits: [] })).toContain("No changes since the previous release.");
  });
});

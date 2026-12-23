import { describe, expect, it } from "vitest";
import { renderNotes } from "../../scripts/release-notes.mjs";

const base = { command: "acme", version: "1.2.0", pi: "1.8.0", repo: "o/acme" };
const entry = [
  "**A headline.**",
  "",
  "Why it matters.",
  "",
  '<img src="assets/changelog/1.2.0-shot.png" width="720" alt="a shot">',
  "",
  "### Added",
  "",
  "- **A thing:** what it does. [More](README.md#a-thing)",
].join("\n");

describe("renderNotes", () => {
  it("opens with the changelog entry, then the pinned pi version, then how to install", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", entry });
    expect(notes.startsWith("**A headline.**\n\nWhy it matters.")).toBe(true);
    expect(notes.indexOf("- **A thing:** what it does.")).toBeLessThan(notes.indexOf("Pins pi **1.8.0**"));
    expect(notes.indexOf("Pins pi **1.8.0**")).toBeLessThan(notes.indexOf("## Install"));
    expect(notes).toContain("https://github.com/earendil-works/pi");
    expect(notes).toContain("https://github.com/o/acme/releases/latest/download/install.sh");
    expect(notes).toContain("SHA256SUMS");
  });

  it("does not repeat the release name as a title, because the release is already titled", () => {
    expect(renderNotes({ ...base, previous: "v1.1.0", entry })).not.toMatch(/^# /m);
  });

  it("pins the entry's links and images to the release's tag by default", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", entry });
    expect(notes).toContain("https://github.com/o/acme/blob/v1.2.0/README.md#a-thing");
    expect(notes).toContain('src="https://raw.githubusercontent.com/o/acme/v1.2.0/assets/changelog/1.2.0-shot.png"');
  });

  it("pins them to the ref it is given, to refresh the notes of an older release", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", entry, ref: "v1.2.0-rc.1" });
    expect(notes).toContain("https://github.com/o/acme/blob/v1.2.0-rc.1/README.md#a-thing");
  });

  it("gives a rollback command naming the previous version without its tag prefix", () => {
    const notes = renderNotes({ ...base, previous: "v1.1.0", entry });
    expect(notes).toContain("acme update 1.1.0");
    expect(notes).not.toContain("acme update v1.1.0");
  });

  it("handles a first release with no previous tag", () => {
    const notes = renderNotes({ ...base, previous: undefined, entry });
    expect(notes).toContain("Pins pi **1.8.0**");
    expect(notes).toContain("nothing to roll back to");
    expect(notes).not.toContain("acme update 1");
  });
});

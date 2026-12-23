import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dialogsOf, say } from "../../../src/extensions/dialogs.js";
import { createFakePi, fakeThemeWithColour } from "./fake-pi.js";

const CYAN = "\u001b[38;2;46;230;255m";
const PURPLE = "\u001b[38;2;139;60;240m";
const END = "\u001b[39m";
/** pi's default theme draws a notice faint, which would dim ours. */
const NOT_FAINT = "\u001b[22m";

const theme = (appearance?: "dark" | "light") => ({ ...fakeThemeWithColour("truecolor"), ...(appearance ? { appearance } : {}) });
/** pi's theme before it is ready: whatever is asked of it throws. */
const brokenTheme = new Proxy({}, { get: () => { throw new Error("Theme not initialized"); } });

// The painter reads the environment to decide on colour, so a developer's own must not leak in.
beforeEach(() => {
  vi.stubEnv("NO_COLOR", "");
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("COLORTERM", "truecolor");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** What pi was given to show for "Saved.". */
function shown(o: { mode?: "tui" | "rpc"; theme?: unknown }, level?: "info" | "warning" | "error"): unknown[] {
  const fake = createFakePi(o);
  say(fake.ctx as never, "Saved.", level);
  expect(fake.notify).toHaveBeenCalledTimes(1);
  return fake.notify.mock.calls[0]!;
}

describe("say", () => {
  it.each([
    ["cyan on a dark theme", theme("dark"), CYAN],
    ["purple on a light one, where cyan fades", theme("light"), PURPLE],
    ["cyan when the theme doesn't say which it is", theme(), CYAN],
    ["cyan when the theme throws, and the notice isn't lost", brokenTheme, CYAN],
    ["the nearest of 256 colours when the terminal has no more", { ...theme("dark"), getColorMode: () => "256color" }, "\u001b[38;5;87m"],
  ])("shows an info notice in the brand's colours: %s", (_what, over, colour) => {
    expect(shown({ theme: over })).toEqual([`${NOT_FAINT}${colour}Saved.${END}`, "info"]);
  });

  it("leaves warnings and errors to pi's own colours", () => {
    for (const level of ["warning", "error"] as const) expect(shown({ theme: theme("dark") }, level)).toEqual(["Saved.", level]);
  });

  it("paints nothing with NO_COLOR", () => {
    vi.stubEnv("NO_COLOR", "1");
    for (const over of [theme("dark"), theme("light"), brokenTheme]) expect(shown({ theme: over })).toEqual(["Saved.", "info"]);
  });

  it("sends plain text over RPC, where the codes would be part of it", () => {
    for (const over of [theme("dark"), theme("light"), brokenTheme]) expect(shown({ mode: "rpc", theme: over })).toEqual(["Saved.", "info"]);
  });

  it("says nothing, and doesn't throw, once the session was replaced", () => {
    const fake = createFakePi();
    fake.invalidate();
    expect(() => say(fake.ctx as never, "Saved.")).not.toThrow();
    expect(() => dialogsOf(fake.ctx as never).notify("Saved.")).not.toThrow();
    expect(fake.notify).not.toHaveBeenCalled();
  });
});

describe("dialogsOf", () => {
  it("asks through pi's own dialogs, hands back their answers, and notifies the way say does", async () => {
    const fake = createFakePi({ theme: theme("dark") });
    fake.select.mockResolvedValue("b");
    fake.input.mockResolvedValue("typed");
    fake.confirm.mockResolvedValue(true);
    const ui = dialogsOf(fake.ctx as never);
    expect(await ui.select("Pick", ["a", "b"])).toBe("b");
    expect(await ui.input("Name", "octocat")).toBe("typed");
    expect(await ui.confirm("Sure?", "It goes away.")).toBe(true);
    ui.notify("Done.");
    ui.notify("Not done.", "warning");
    expect(fake.select).toHaveBeenCalledWith("Pick", ["a", "b"]);
    expect(fake.input).toHaveBeenCalledWith("Name", "octocat");
    expect(fake.confirm).toHaveBeenCalledWith("Sure?", "It goes away.");
    expect(fake.notify.mock.calls).toEqual([[`${NOT_FAINT}${CYAN}Done.${END}`, "info"], ["Not done.", "warning"]]);
  });
});

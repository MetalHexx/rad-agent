import { describe, expect, it } from "vitest";
import { dialogsOf, say } from "../../../src/extensions/dialogs.js";
import { createFakePi } from "./fake-pi.js";

describe("say", () => {
  it("shows an info notice unless told another level", () => {
    const fake = createFakePi();
    say(fake.ctx as never, "Saved.");
    say(fake.ctx as never, "Not saved.", "error");
    expect(fake.notify.mock.calls).toEqual([["Saved.", "info"], ["Not saved.", "error"]]);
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
  it("asks through pi's own dialogs and hands back their answers", async () => {
    const fake = createFakePi();
    fake.select.mockResolvedValue("b");
    fake.input.mockResolvedValue("typed");
    fake.confirm.mockResolvedValue(true);
    const ui = dialogsOf(fake.ctx as never);
    expect(await ui.select("Pick", ["a", "b"])).toBe("b");
    expect(await ui.input("Name", "octocat")).toBe("typed");
    expect(await ui.confirm("Sure?", "It goes away.")).toBe(true);
    ui.notify("Done.");
    expect(fake.select).toHaveBeenCalledWith("Pick", ["a", "b"]);
    expect(fake.input).toHaveBeenCalledWith("Name", "octocat");
    expect(fake.confirm).toHaveBeenCalledWith("Sure?", "It goes away.");
    expect(fake.notify).toHaveBeenCalledWith("Done.", "info");
  });
});

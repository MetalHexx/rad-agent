import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPainter } from "../../../src/tui-components/brand.js";
import { BANNER } from "../../../src/tui-components/banner.js";
import { createWelcomeExtension, noUsableProvider } from "../../../src/extensions/welcome/index.js";
import { createWelcomeComponent, WELCOME_OVERLAY_OPTIONS } from "../../../src/tui-components/welcome.js";
import { PRODUCT } from "../../../src/product.js";
import { createFakePi, fakeTheme, PI_NO_MODEL, stripAnsi, type FakeOptions } from "./fake-pi.js";

beforeEach(() => {
  vi.stubEnv("NO_COLOR", "");
  vi.stubEnv("TERM", "xterm-256color");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type Built = { render(width: number): string[]; handleInput(data: string): void };

/** Starts with no usable model provider unless the test says otherwise. */
function launch(mode: "tui" | "rpc" | "print" | "json", reason: string, opts: FakeOptions = {}) {
  const fake = createFakePi({ mode, model: PI_NO_MODEL, available: [], ...opts });
  createWelcomeExtension({ product: PRODUCT })(fake.pi);
  return fake.emit("session_start", { reason }).then(() => fake);
}

/** The window pi would build from the factory the extension handed to `custom()`. */
function build(
  fake: Awaited<ReturnType<typeof launch>>,
  { rows = 40, theme = fakeTheme, done = () => {} } = {},
): Built {
  const factory = fake.custom.mock.calls[0]![0] as (...args: unknown[]) => Built;
  return factory({ terminal: { rows } }, theme, {}, done);
}

const visible = (lines: string[]) => lines.map(stripAnsi);

/** The words only: no colour, no frame, wrapped lines joined into one. */
const words = (lines: string[]) =>
  visible(lines)
    .join(" ")
    .replace(/[│╭╮╰╯─]/g, " ")
    .replace(/\s+/g, " ");

describe("welcome: when it shows", () => {
  it("asks pi for an overlay with explicit placement", async () => {
    const fake = await launch("tui", "startup");
    expect(fake.custom).toHaveBeenCalledTimes(1);
    expect(fake.custom.mock.calls[0]![1]).toEqual({ overlay: true, overlayOptions: WELCOME_OVERLAY_OPTIONS });
  });

  it("shows only when there is no model and nothing available", async () => {
    const cases: [string, FakeOptions, boolean][] = [
      ["no model, nothing available", { model: PI_NO_MODEL, available: [] }, true],
      ["a missing model, nothing available", { model: undefined, available: [] }, true],
      ["a real model, nothing available", { model: { provider: "stub", id: "stub-model", api: "openai-completions" }, available: [] }, false],
      ["a model with only some fields unknown, nothing available", { model: { provider: "unknown", id: "m", api: "unknown" }, available: [] }, false],
      ["no model, something available", { model: PI_NO_MODEL, available: [{}] }, false],
      ["a model and something available", { model: { id: "m" }, available: [{}] }, false],
    ];
    for (const [name, opts, shows] of cases) {
      const fake = await launch("tui", "startup", opts);
      expect(fake.custom.mock.calls.length, name).toBe(shows ? 1 : 0);
    }
  });

  it("does not show when reading the model or the available list throws", () => {
    const none = { getAvailable: () => [] };
    const throws = () => {
      throw new Error("stale");
    };
    expect(noUsableProvider({ model: PI_NO_MODEL, modelRegistry: none } as never)).toBe(true);
    expect(noUsableProvider({ get model() { return throws(); }, modelRegistry: none } as never)).toBe(false);
    expect(noUsableProvider({ model: PI_NO_MODEL, modelRegistry: { getAvailable: throws } } as never)).toBe(false);
  });

  it("does not show on reload, or in print, json and rpc modes", async () => {
    for (const [mode, reason] of [
      ["tui", "reload"],
      ["tui", "new"],
      ["print", "startup"],
      ["json", "startup"],
      ["rpc", "startup"],
    ] as const) {
      const fake = await launch(mode, reason);
      expect(fake.custom, `${mode} ${reason}`).not.toHaveBeenCalled();
    }
  });

  it("does not throw when the overlay request is rejected", async () => {
    const fake = createFakePi({ mode: "tui", model: PI_NO_MODEL, available: [] });
    fake.custom.mockImplementation(() => Promise.reject(new Error("stale")));
    createWelcomeExtension({ product: PRODUCT })(fake.pi);
    await fake.emit("session_start", { reason: "startup" });
    await new Promise((resolve) => setImmediate(resolve));
  });

  it("is dismissed by any key, once, and is not awaited", async () => {
    const fake = createFakePi({ mode: "tui", model: PI_NO_MODEL, available: [] });
    let resolveCustom: () => void = () => {};
    fake.custom.mockImplementation(() => new Promise<void>((resolve) => (resolveCustom = resolve)));
    createWelcomeExtension({ product: PRODUCT })(fake.pi);
    await fake.emit("session_start", { reason: "startup" });

    const done = vi.fn();
    const window = build(fake, { done });
    expect(done).not.toHaveBeenCalled();
    window.handleInput("x");
    window.handleInput("y");
    expect(done).toHaveBeenCalledTimes(1);
    resolveCustom();
  });
});

describe("welcome: what is drawn", () => {
  async function window(options?: Parameters<typeof build>[1]) {
    return build(await launch("tui", "startup"), options);
  }

  it("says what Rad Agent is, how to sign in three ways, and what each costs", async () => {
    const text = words((await window()).render(80));
    expect(text).toContain("Rad Agent is a coding agent for the whole team, built on pi.");
    for (const command of ["/login github-copilot", "/login anthropic", "/login"]) expect(text).toContain(command);
    expect(text).toMatch(/allowances/);
    expect(text).toMatch(/per token as extra usage/);
    expect(text).toMatch(/Billed to that key/);
    expect(text).toContain("Press any key to continue");
  });

  it("makes every line exactly the box width, and draws a frame", async () => {
    const w = await window();
    for (const width of [12, 30, 40, 59, 60, 71, 72, 76, 80, 200]) {
      const lines = visible(w.render(width));
      const boxWidth = Math.min(width, 76);
      for (const line of lines) expect(line.length).toBe(boxWidth);
      expect(lines[0]![0]).toBe("╭");
      expect(lines[0]!.at(-1)).toBe("╮");
      expect(lines.at(-1)![0]).toBe("╰");
      expect(lines.at(-1)!.at(-1)).toBe("╯");
      for (const line of lines.slice(1, -1)) {
        expect(line[0]).toBe("│");
        expect(line.at(-1)).toBe("│");
      }
    }
  });

  it("draws the banner at 80 columns and a one-line title at 60", async () => {
    const w = await window();
    const wide = visible(w.render(80)).join("\n");
    for (const line of BANNER) expect(wide).toContain(line.trimEnd());

    const narrow = visible(w.render(60)).join("\n");
    expect(BANNER.some((line) => narrow.includes(line.trimEnd()))).toBe(false);
    expect(narrow).toContain("Rad Agent");
  });

  it("draws the title instead of the banner on a terminal too short for it", async () => {
    const fake = await launch("tui", "startup");
    const short = visible(build(fake, { rows: 20 }).render(80)).join("\n");
    expect(BANNER.some((line) => short.includes(line.trimEnd()))).toBe(false);
    expect(short).toContain("Press any key to continue");

    const tall = visible(build(fake, { rows: 40 }).render(80)).join("\n");
    expect(tall).toContain(BANNER[0]!.trimEnd());
  });

  it("does not draw the banner once the product has another name", () => {
    const renamed = { ...PRODUCT, name: "Other Agent" };
    const lines = visible(createWelcomeComponent(renamed, createPainter("none"), () => {}).render(80)).join("\n");
    expect(BANNER.some((line) => lines.includes(line.trimEnd()))).toBe(false);
    expect(lines).toContain("Other Agent is a coding agent");
  });

  it("stacks the options at narrow widths so nothing is cut", async () => {
    const lines = visible((await window()).render(50));
    expect(lines.join("\n")).toContain("/login github-copilot");
    for (const line of lines) expect(line.length).toBe(50);
  });

  it("is a tiny fallback, not a crash, at absurd widths", async () => {
    const lines = (await window()).render(5);
    expect(lines.every((line) => line.length <= 5)).toBe(true);
  });
});

describe("welcome: colour", () => {
  it("uses 24-bit brand colours when pi reports a truecolor terminal, on the panel background", async () => {
    const fake = await launch("tui", "startup");
    const lines = build(fake, { theme: { ...fakeTheme, getColorMode: () => "truecolor" } as never }).render(80);
    const raw = lines.join("\n");
    expect(raw).toContain("48;2;30;27;58"); // panel
    expect(raw).toContain("38;2;230;63;240"); // accent, top of the banner gradient
    expect(raw).toContain("38;2;46;230;255"); // highlight, bottom of the gradient
    expect(raw).toContain("38;2;236;232;248"); // body text, set so a light terminal theme stays readable
  });

  it("falls back to 256 colours when pi says so", async () => {
    const fake = await launch("tui", "startup");
    const raw = build(fake, { theme: { ...fakeTheme, getColorMode: () => "256color" } as never })
      .render(80)
      .join("\n");
    expect(raw).toMatch(/\u001b\[48;5;\d+m/);
    expect(raw).not.toMatch(/\u001b\[[34]8;2;/);
  });

  it("uses no colour at all when NO_COLOR is set, but still has every word and the frame", async () => {
    vi.stubEnv("NO_COLOR", "1");
    const fake = await launch("tui", "startup");
    const lines = build(fake, { theme: { ...fakeTheme, getColorMode: () => "truecolor" } as never }).render(80);
    // Bold is allowed: it is how emphasis survives a monochrome terminal. Colour is not.
    expect(lines.join("\n")).not.toMatch(/\u001b\[(3[0-9]|4[0-9]|9[0-9]|10[0-9]);?/);
    expect(lines.join("\n")).not.toMatch(/\u001b\[[34]8;/);
    const text = visible(lines).join("\n");
    expect(text).toContain("Press any key to continue");
    expect(text).toContain("╭");
  });
});

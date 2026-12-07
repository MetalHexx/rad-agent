import { vi } from "vitest";

type Handler = (event: unknown, ctx: unknown) => unknown;

export const fakeTheme = {
  fg: (color: string, text: string) => `\u001b[3${color.length % 8}m${text}\u001b[39m`,
  bold: (text: string) => `\u001b[1m${text}\u001b[22m`,
};

/** `fakeTheme` as pi's theme reports itself on a terminal with the given colour support. */
export const fakeThemeWithColour = (mode: "truecolor" | "256color") => ({ ...fakeTheme, getColorMode: () => mode });

export const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

export interface FakeOptions {
  mode?: "tui" | "rpc" | "json" | "print";
  cwd?: string;
  sessionName?: string;
}

/** A minimal ExtensionAPI plus ExtensionContext whose getters throw once `invalidate()` is called, as pi's do. */
export function createFakePi(opts: FakeOptions = {}) {
  const handlers = new Map<string, Handler[]>();
  let stale = false;
  let sessionName = opts.sessionName;

  const guard = <T>(value: () => T): T => {
    if (stale) throw new Error("This extension ctx is stale after session replacement or reload.");
    return value();
  };

  const setTitle = vi.fn((_title: string) => guard(() => undefined));
  const setHeader = vi.fn((_factory: unknown) => guard(() => undefined));
  const custom = vi.fn((_factory: unknown, _options?: unknown) => guard(() => Promise.resolve()));
  const notify = vi.fn((_message: string, _type?: string) => guard(() => undefined));

  const mode = opts.mode ?? "tui";
  const ctx = {
    get mode() {
      return guard(() => mode);
    },
    get hasUI() {
      return guard(() => mode === "tui" || mode === "rpc");
    },
    get cwd() {
      return guard(() => opts.cwd ?? "/work/my-project");
    },
    get ui() {
      return guard(() => ({ setTitle, setHeader, custom, notify }));
    },
  };

  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    getSessionName: () => guard(() => sessionName),
  };

  return {
    pi: pi as never,
    ctx,
    setTitle,
    setHeader,
    custom,
    notify,
    invalidate: () => {
      stale = true;
    },
    setSessionName: (name: string | undefined) => {
      sessionName = name;
    },
    emit: async (type: string, extra: Record<string, unknown> = {}) => {
      for (const handler of handlers.get(type) ?? []) await handler({ type, ...extra }, ctx);
    },
  };
}

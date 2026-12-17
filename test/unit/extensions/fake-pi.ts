import { vi } from "vitest";

type Handler = (event: unknown, ctx: unknown) => unknown;

export const fakeTheme = {
  fg: (color: string, text: string) => `\u001b[3${color.length % 8}m${text}\u001b[39m`,
  bold: (text: string) => `\u001b[1m${text}\u001b[22m`,
};

/** `fakeTheme` as pi's theme reports itself on a terminal with the given colour support. */
export const fakeThemeWithColour = (mode: "truecolor" | "256color") => ({ ...fakeTheme, getColorMode: () => mode });

export const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

/** What real pi reports as `ctx.model` when it has chosen no model: a placeholder, never `undefined`. */
export const PI_NO_MODEL = { provider: "unknown", id: "unknown", api: "unknown", name: "unknown" };

const DEFAULT_MODEL = { provider: "stub", id: "stub-model" };
const DEFAULT_AVAILABLE: unknown[] = [{}];

export interface FakeOptions {
  mode?: "tui" | "rpc" | "json" | "print";
  cwd?: string;
  sessionName?: string;
  /** pi's chosen model. Defaults to a stub model, so a provider is usable; pass `PI_NO_MODEL` for none. */
  model?: unknown;
  /** What `modelRegistry.getAvailable()` returns. Defaults to one entry; pass `[]` for no usable provider. */
  available?: unknown[];
  systemPrompt?: { customPrompt?: string };
  /** Whether the agent is idle. Defaults to true. */
  idle?: boolean;
  /** What `modelRegistry.complete()` answers. Defaults to a rejection. */
  complete?: (...args: unknown[]) => Promise<unknown>;
}

/** A minimal ExtensionAPI plus ExtensionContext whose getters throw once `invalidate()` is called, as pi's do. */
export function createFakePi(opts: FakeOptions = {}) {
  const handlers = new Map<string, Handler[]>();
  let stale = false;
  let sessionName = opts.sessionName;
  const tools = new Map<string, unknown>();
  const commands = new Map<string, unknown>();
  const model = "model" in opts ? opts.model : DEFAULT_MODEL;
  const available = "available" in opts ? opts.available : DEFAULT_AVAILABLE;

  const guard = <T>(value: () => T): T => {
    if (stale) throw new Error("This extension ctx is stale after session replacement or reload.");
    return value();
  };

  const setTitle = vi.fn((_title: string) => guard(() => undefined));
  const setHeader = vi.fn((_factory: unknown) => guard(() => undefined));
  const custom = vi.fn((_factory: unknown, _options?: unknown) => guard(() => Promise.resolve()));
  const notify = vi.fn((_message: string, _type?: string) => guard(() => undefined));
  const confirm = vi.fn((..._args: unknown[]) => guard(() => Promise.resolve(false)));
  const select = vi.fn((..._args: unknown[]) => guard(() => Promise.resolve(undefined as unknown)));
  const input = vi.fn((..._args: unknown[]) => guard(() => Promise.resolve(undefined as unknown)));
  let editorText = "";
  const setEditorText = vi.fn((text: string) => guard(() => void (editorText = text)));
  const getEditorText = vi.fn(() => guard(() => editorText));

  const complete = vi.fn((...args: unknown[]) => guard(() => (opts.complete ?? (() => Promise.reject(new Error("no model call expected"))))(...args)));
  const mode = opts.mode ?? "tui";
  const ctx = {
    get mode() {
      return guard(() => mode);
    },
    get model() {
      return guard(() => model);
    },
    get modelRegistry() {
      return guard(() => ({ getAvailable: () => guard(() => available ?? []), complete }));
    },
    isIdle: () => guard(() => opts.idle ?? true),
    get hasUI() {
      return guard(() => mode === "tui" || mode === "rpc");
    },
    get cwd() {
      return guard(() => opts.cwd ?? "/work/my-project");
    },
    get ui() {
      return guard(() => ({ setTitle, setHeader, custom, notify, confirm, select, input, setEditorText, getEditorText }));
    },
  };

  let activeTools: string[] = [];
  const getActiveTools = vi.fn(() => guard(() => [...activeTools]));
  const setActiveTools = vi.fn((names: string[]) => guard(() => void (activeTools = [...names])));
  const getAllTools = vi.fn(() => guard(() => [...tools.keys()].map((name) => ({ name }))));
  const sendMessage = vi.fn((..._args: unknown[]) => guard(() => undefined));
  const sendUserMessage = vi.fn((..._args: unknown[]) => guard(() => undefined));
  const appendUsage = vi.fn((..._args: unknown[]) => guard(() => undefined));

  /** What a `tool_call` handler can answer: the first one that blocks wins. */
  type ToolCallResult = { block?: boolean; reason?: string } | undefined;

  async function emit(type: "tool_call", extra?: Record<string, unknown>): Promise<ToolCallResult>;
  async function emit(type: string, extra?: Record<string, unknown>): Promise<Record<string, unknown>>;
  async function emit(type: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    const event: Record<string, unknown> = {
      type,
      ...(type === "before_agent_start"
        ? {
            systemPromptOptions: {
              sections: {},
              customPrompt: opts.systemPrompt?.customPrompt,
              promptGuidelines: [],
              toolSnippets: {},
              toolGuidelines: {},
            },
          }
        : {}),
      ...extra,
    };
    let blocked: ToolCallResult;
    for (const handler of handlers.get(type) ?? []) {
      const result = (await handler(event, ctx)) as ToolCallResult;
      if (type === "tool_call" && result?.block && !blocked) blocked = result;
    }
    return type === "tool_call" ? blocked : event;
  }

  const pi = {
    getActiveTools,
    setActiveTools,
    getAllTools,
    sendMessage,
    sendUserMessage,
    appendUsage,
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    getSessionName: () => guard(() => sessionName),
    registerTool(def: { name: string }) {
      tools.set(def.name, def);
    },
    registerCommand(name: string, options: unknown) {
      commands.set(name, options);
    },
  };

  return {
    pi: pi as never,
    ctx,
    setTitle,
    setHeader,
    custom,
    notify,
    confirm,
    select,
    input,
    tools,
    commands,
    invalidate: () => {
      stale = true;
    },
    setSessionName: (name: string | undefined) => {
      sessionName = name;
    },
    /** Dispatches the event to every handler in order and returns the event object they saw; for `tool_call`, the first blocking answer. */
    emit,
    getActiveTools,
    setActiveTools,
    getAllTools,
    sendMessage,
    sendUserMessage,
    appendUsage,
    complete,
  };
}

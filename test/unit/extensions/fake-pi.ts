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
  /** pi's current theme, as `ctx.ui.theme`. Defaults to `fakeTheme`. */
  theme?: unknown;
}

/** What the person picks in a select: the option, a choice from the ones offered, or nothing. */
export type Picked = string | undefined | ((options: string[], title: string) => string | undefined);

/** A person at the dialogs: they answer from queues the test fills, and what they saw is kept. With nothing left in a queue they dismiss a dialog and say no to a question. */
export function personAt(fake: ReturnType<typeof createFakePi>, answers: { select?: Picked[]; input?: Array<string | undefined>; confirm?: Array<boolean | (() => boolean)> } = {}) {
  const queues = { select: [...(answers.select ?? [])], input: [...(answers.input ?? [])], confirm: [...(answers.confirm ?? [])] };
  const selects: Array<{ title: string; options: string[] }> = [];
  const confirms: Array<{ title: string; message: string }> = [];
  fake.select.mockImplementation(async (...args: unknown[]) => {
    const [title, options] = args as [string, string[]];
    selects.push({ title, options });
    const next = queues.select.shift();
    return typeof next === "function" ? next(options, title) : next;
  });
  fake.input.mockImplementation(async () => queues.input.shift());
  fake.confirm.mockImplementation(async (...args: unknown[]) => {
    const [title, message] = args as [string, string];
    confirms.push({ title, message });
    const next = queues.confirm.shift() ?? false;
    return typeof next === "function" ? next() : next;
  });
  /** The notices, without their colours. */
  const notes = (): string[] => fake.notify.mock.calls.map((call) => stripAnsi(String(call[0])));
  return { answers: queues, selects, confirms, notes };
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

  const mode = opts.mode ?? "tui";
  const theme = opts.theme ?? fakeTheme;
  const ctx = {
    get mode() {
      return guard(() => mode);
    },
    get model() {
      return guard(() => model);
    },
    get modelRegistry() {
      return guard(() => ({ getAvailable: () => guard(() => available ?? []) }));
    },
    isIdle: () => guard(() => opts.idle ?? true),
    get hasUI() {
      return guard(() => mode === "tui" || mode === "rpc");
    },
    get cwd() {
      return guard(() => opts.cwd ?? "/work/my-project");
    },
    get ui() {
      return guard(() => ({ theme, setTitle, setHeader, custom, notify, confirm, select, input, setEditorText, getEditorText }));
    },
  };

  let activeTools: string[] = [];
  const getActiveTools = vi.fn(() => guard(() => [...activeTools]));
  const setActiveTools = vi.fn((names: string[]) => guard(() => void (activeTools = [...names])));
  const getAllTools = vi.fn(() => guard(() => [...tools.keys()].map((name) => ({ name }))));
  const getCommands = vi.fn(() => guard(() => [...commands.keys()].map((name) => ({ name, source: "extension" }))));
  const sendMessage = vi.fn((..._args: unknown[]) => guard(() => undefined));
  const sendUserMessage = vi.fn((..._args: unknown[]) => guard(() => undefined));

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
    getCommands,
    sendMessage,
    sendUserMessage,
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
    getCommands,
    sendMessage,
    sendUserMessage,
  };
}

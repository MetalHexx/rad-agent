import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import type { TextKit } from "../tui-components/panel/text-kit.js";

export interface PiRuntime {
  main(args: string[], options?: { extensionFactories?: InlineExtension[] }): Promise<void>;
  /** pi's own `VERSION` export, e.g. "1.8.0". */
  version: string;
  /** Resolves to undefined when pi's drawing package can't be loaded. */
  textKit(o: { colour: boolean }): Promise<TextKit | undefined>;
}

type Style = (text: string) => string;

const MARKDOWN_STYLES = [
  "heading",
  "link",
  "linkUrl",
  "code",
  "codeBlock",
  "codeBlockBorder",
  "quote",
  "quoteBorder",
  "hr",
  "listBullet",
  "bold",
  "italic",
  "strikethrough",
  "underline",
] as const;

type MarkdownTheme = Record<(typeof MARKDOWN_STYLES)[number], Style>;

interface PiModule {
  main?: PiRuntime["main"];
  VERSION?: string;
  getMarkdownTheme?: () => MarkdownTheme;
}

/** The parts of pi's drawing package the text kit uses. */
interface PiTuiModule {
  Markdown: new (text: string, paddingX: number, paddingY: number, theme: MarkdownTheme) => { render(width: number): readonly string[] };
  visibleWidth(text: string): number;
  truncateToWidth(text: string, max: number, ellipsis?: string, pad?: boolean): string;
  wrapTextWithAnsi(text: string, width: number): string[];
  setCapabilityOverrides(overrides: { hyperlinks?: boolean; images?: null }): void;
}

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const PI_TUI_PACKAGE = "@earendil-works/pi-tui";

const plainStyle: Style = (text) => text;
const PLAIN_MARKDOWN_THEME: MarkdownTheme = {
  ...(Object.fromEntries(MARKDOWN_STYLES.map((name) => [name, plainStyle])) as MarkdownTheme),
  // Struck-out text means "not this": without colour or styles the marks stay, or it would read as wanted.
  strikethrough: (text) => `~~${text}~~`,
};

let tuiModule: Promise<PiTuiModule | undefined> | undefined;

/**
 * Loads pi's drawing package on first use, never at startup, and remembers the outcome. This is a second copy of a
 * package pi carries inside its own bundle. That is safe only because nothing from this copy is ever handed to pi:
 * the text kit returns strings, never components, keys or classes. Links always show their address beside their text.
 */
function loadTui(): Promise<PiTuiModule | undefined> {
  tuiModule ??= (async () => {
    try {
      const mod = (await import(PI_TUI_PACKAGE)) as PiTuiModule;
      mod.setCapabilityOverrides({ hyperlinks: false, images: null });
      return mod;
    } catch {
      return undefined;
    }
  })();
  return tuiModule;
}

/** pi's own Markdown theme, read from the pi that is running; plain functions without colour or when it is unavailable. */
function markdownTheme(mod: PiModule, colour: boolean): MarkdownTheme {
  if (!colour || typeof mod.getMarkdownTheme !== "function") return PLAIN_MARKDOWN_THEME;
  try {
    return mod.getMarkdownTheme();
  } catch {
    return PLAIN_MARKDOWN_THEME;
  }
}

/** `bundled`: `mod` is pi's bundled entry, which carries its own copy of the drawing package. */
export function toRuntime(mod: PiModule, { bundled }: { bundled: boolean }): PiRuntime | undefined {
  if (typeof mod.main !== "function") return undefined;
  return {
    main: mod.main,
    version: String(mod.VERSION ?? ""),
    async textKit({ colour }) {
      // Loaded by its public entry, pi draws with the very module `loadTui` changes a setting of: leave it alone.
      if (!bundled) return undefined;
      const tui = await loadTui();
      if (!tui) return undefined;
      const theme = markdownTheme(mod, colour);
      return {
        width: (text) => tui.visibleWidth(text),
        cut: (text, columns) => tui.truncateToWidth(text, Math.max(0, columns), ""),
        wrap: (text, columns) => tui.wrapTextWithAnsi(text, Math.max(1, columns)),
        markdown(text, columns) {
          const limit = Math.max(1, columns);
          const draw = (using: MarkdownTheme): string[] =>
            new tui.Markdown(text, 0, 0, using).render(limit).map((line) => tui.truncateToWidth(line, limit, ""));
          try {
            return draw(theme);
          } catch (error) {
            // pi's theme reads its styles lazily and throws before pi has set it up: draw plain rather than fail the screen.
            if (theme === PLAIN_MARKDOWN_THEME) throw error;
            return draw(PLAIN_MARKDOWN_THEME);
          }
        },
      };
    },
  };
}

/**
 * The only place pi is imported at runtime. Prefers pi's bundled entry (several times faster to
 * load than the public one) and falls back to the public entry when the bundle is absent.
 */
export async function loadPi(): Promise<PiRuntime> {
  const entry = import.meta.resolve(PI_PACKAGE);
  const bundleUrl = new URL("./bundle/index.js", entry);
  if (existsSync(fileURLToPath(bundleUrl))) {
    const runtime = toRuntime((await import(bundleUrl.href)) as PiModule, { bundled: true });
    if (runtime) return runtime;
  }
  const runtime = toRuntime((await import(PI_PACKAGE)) as PiModule, { bundled: false });
  if (!runtime) throw new Error(`${PI_PACKAGE} does not export a main function`);
  return runtime;
}

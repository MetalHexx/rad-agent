import { neutralCwd, runCommand, type RunCommand } from "./run.js";

const TIMEOUT_MS = 10_000;

/** Whether `url` is one of our own `https://github.com/...` addresses, and nothing a program could take as another. */
function isGitHubUrl(url: string): boolean {
  if (!url.startsWith("https://github.com/") || /[\p{Cc}\p{Cf}\s"<>\\^`{|}]/u.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.host === "github.com" && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}

/**
 * Opens one of our own `https://github.com/` addresses in the person's browser; any other url is refused. The
 * opener runs without a shell from a neutral folder. Resolves to whether it started.
 */
export async function openInBrowser(url: string, run: RunCommand = runCommand, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (!isGitHubUrl(url)) return false;
  const opener: { file: string; args: string[] } =
    platform === "win32"
      ? { file: "rundll32", args: ["url.dll,FileProtocolHandler", url] }
      : { file: platform === "darwin" ? "open" : "xdg-open", args: [url] };
  const result = await run(opener.file, opener.args, { cwd: neutralCwd(), timeoutMs: TIMEOUT_MS });
  return result.code === 0;
}

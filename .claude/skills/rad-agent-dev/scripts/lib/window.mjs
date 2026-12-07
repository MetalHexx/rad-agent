/**
 * Opening the app in a new terminal window. A new window does not inherit the spawning process's environment, so the
 * window runs `dev.mjs exec <run-dir>`, which applies the environment from the run folder itself. `windowPlan` is pure
 * (it only says what to run) so each platform's command can be tested without a window.
 *
 * To support a terminal that is not listed, add it to `LINUX_TERMINALS` (or to the Windows or macOS branch), add a case to
 * `test/unit/dev-launcher.test.ts`, and send a pull request.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Tried in order. `before` goes between the terminal's name and the command it should run. */
const LINUX_TERMINALS = [
  { command: "x-terminal-emulator", label: "the default terminal", before: ["-e"] },
  { command: "gnome-terminal", label: "GNOME Terminal", before: ["--"] },
  { command: "konsole", label: "Konsole", before: ["-e"] },
  { command: "xfce4-terminal", label: "Xfce Terminal", before: ["-x"] },
  { command: "kitty", label: "kitty", before: [] },
  { command: "alacritty", label: "Alacritty", before: ["-e"] },
  { command: "wezterm", label: "WezTerm", before: ["start", "--"] },
  { command: "xterm", label: "xterm", before: ["-e"] },
];

/** True when `name` is an executable file in a PATH folder. Uses `access`, which also sees Windows app aliases like `wt.exe`. */
export function hasCommand(name, env = process.env, platform = process.platform) {
  const win = platform === "win32";
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  // A PATH entry may be quoted on Windows (`"C:\Program Files\x"`); the quotes are not part of the folder.
  const folders = (env[pathKey] ?? "").split(win ? ";" : ":").map((folder) => folder.replace(/^"(.*)"$/, "$1")).filter(Boolean);
  const extensions = win && !/\.[a-z0-9]+$/i.test(name) ? (env.PATHEXT ?? ".EXE;.CMD").split(";") : [""];
  for (const folder of folders) {
    for (const extension of extensions) {
      try {
        accessSync(join(folder, name + extension), win ? constants.F_OK : constants.X_OK);
        return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

const singleQuoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The one command a user can paste into their own terminal to run a prepared folder. It starts with a bare `node`, which
 * PowerShell, cmd, bash, zsh and fish all accept: PowerShell rejects a quoted command name without `&`, and `&` is
 * another operator in cmd.
 */
export function pasteCommand(platform, script, runDir) {
  if (platform === "win32") return `node "${script}" exec "${runDir}"`;
  return `node ${singleQuoted(script)} exec ${singleQuoted(runDir)}`;
}

function shellScript(node, script, runDir) {
  return `#!/bin/sh\nexec ${singleQuoted(node)} ${singleQuoted(script)} exec ${singleQuoted(runDir)}\n`;
}

/**
 * What to run to open a window on `platform`, or undefined when there is no way to (SSH, a headless box, an unknown OS).
 * `has(command)` says whether a command is installed. The result is `{ id, label, command, args, verbatim?, file? }`:
 * `file` is a launcher script to write first (`{ path, text }`), `verbatim` means the args are passed to Windows as is.
 * `title` names the Windows window; it should have no spaces.
 */
export function windowPlan({ platform, env, has, node, script, runDir, title = "dev" }) {
  if (platform === "win32") {
    if (has("wt.exe")) {
      return { id: "wt", label: "Windows Terminal", command: "wt.exe", args: ["-w", "new", "--title", title, node, script, "exec", runDir] };
    }
    // `start` treats the first quoted argument as the window title; /s lets the outer quotes be dropped.
    const line = `"start "${title}" "${node}" "${script}" exec "${runDir}""`;
    return { id: "cmd", label: "a console window", command: "cmd.exe", args: ["/d", "/s", "/c", line], verbatim: true };
  }
  if (platform === "darwin") {
    if (!has("open")) return undefined;
    const path = join(runDir, "launch.command");
    return { id: "mac", label: "Terminal", command: "open", args: [path], file: { path, text: shellScript(node, script, runDir) } };
  }
  if (platform === "linux") {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return undefined;
    const found = LINUX_TERMINALS.find((terminal) => has(terminal.command));
    if (!found) return undefined;
    const path = join(runDir, "launch.sh");
    return {
      id: found.command,
      label: found.label,
      command: found.command,
      args: [...found.before, "sh", path],
      file: { path, text: shellScript(node, script, runDir) },
    };
  }
  return undefined;
}

/** Writes the plan's launcher script, if any, and starts the window. Resolves `{ ok: true }` or `{ ok: false, error }`. */
export function openWindow(plan, run = spawn) {
  return new Promise((resolve) => {
    try {
      if (plan.file) writeFileSync(plan.file.path, plan.file.text, { mode: 0o755 });
      const child = run(plan.command, plan.args, {
        detached: true,
        stdio: "ignore",
        windowsVerbatimArguments: plan.verbatim === true,
      });
      child.once("error", (error) => resolve({ ok: false, error: error.message }));
      child.once("spawn", () => {
        child.unref();
        resolve({ ok: true });
      });
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

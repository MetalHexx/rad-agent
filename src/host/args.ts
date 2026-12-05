export type Route =
  | { kind: "pi"; args: string[] }
  | { kind: "self-update"; version?: string; force: boolean; thenPi?: string[] }
  | { kind: "update-help"; error?: string };

const VERSION_ARGUMENT = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

interface Lifted {
  rest: string[];
  /** The `--agent-dir <dir>` pairs, flattened, in order. */
  agentDir: string[];
}

/** Takes `--agent-dir <dir>` pairs out of `argv` (up to a `--`), as pi does; a flag without a value is left for pi to reject. */
function liftAgentDir(argv: string[]): Lifted {
  const rest: string[] = [];
  const agentDir: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === "--agent-dir" && i + 1 < argv.length) {
      agentDir.push(arg, argv[++i]!);
      continue;
    }
    rest.push(arg);
  }
  return { rest, agentDir };
}

/**
 * Decides who handles a command line. `update` mirrors pi 1.8.0's grammar
 * (`update [source|self|pi] [--self|--extensions|--models|--all] [--extension <source>] [--approve|--no-approve] [--force]`):
 * updating pi itself becomes this product's own update, updating packages and model catalogs stays with pi.
 */
export function routeArgs(argv: string[]): Route {
  const { rest, agentDir } = liftAgentDir(argv);
  if (rest[0] !== "update") return { kind: "pi", args: argv };

  const usage = (error: string): Route => ({ kind: "update-help", error });
  let problem: string | undefined;
  let force = false;
  let help = false;
  let self = false;
  let extensions = false;
  let models = false;
  let all = false;
  let approve: string | undefined;
  let extensionSource: string | undefined;
  const positionals: string[] = [];

  for (let i = 1; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "-h" || arg === "--help") help = true;
    else if (arg === "--force") force = true;
    else if (arg === "--self") self = true;
    else if (arg === "--extensions") extensions = true;
    else if (arg === "--models") models = true;
    else if (arg === "--all") all = true;
    else if (arg === "--approve" || arg === "-a") approve = "--approve";
    else if (arg === "--no-approve" || arg === "-na") approve = "--no-approve";
    else if (arg === "--extension") {
      const value = rest[++i];
      if (value === undefined || value.startsWith("-")) problem ??= "--extension needs a package source";
      else extensionSource = value;
    } else if (arg.startsWith("-")) problem ??= `Unknown option ${arg} for "update".`;
    else positionals.push(arg);
  }

  if (help) return { kind: "update-help" };
  if (positionals.length > 1) problem ??= `Unexpected argument ${positionals[1]}.`;
  if (problem) return usage(problem);
  const source = positionals[0];

  if (source !== undefined && VERSION_ARGUMENT.test(source)) {
    if (self || extensions || models || all || extensionSource !== undefined) {
      return usage("A version cannot be combined with other update targets.");
    }
    return { kind: "self-update", version: source.replace(/^v/, ""), force };
  }
  if (models || extensionSource !== undefined) return { kind: "pi", args: argv };

  if (source !== undefined && source !== "self" && source !== "pi") return { kind: "pi", args: argv };

  if (all && (source !== undefined || self || extensions)) {
    return usage("--all cannot be combined with --self, --extensions, or a positional target.");
  }
  if (all || (extensions && (self || source !== undefined))) {
    const thenPi = ["update", "--extensions", ...(approve ? [approve] : []), ...agentDir];
    return { kind: "self-update", force, thenPi };
  }
  if (extensions) return { kind: "pi", args: argv };
  return { kind: "self-update", force };
}

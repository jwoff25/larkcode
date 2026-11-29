import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { initHarness, StepwiseError } from "@stepwise/core";
import { type Mode, ModeSchema } from "@stepwise/schema";

/** Where a CLI run reads its working directory and writes its output. */
export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
}

const HELP = `LarkCode: build software with an AI that teaches, about 50 lines at a time.

Usage: stepwise <command> [options]

Commands:
  init [path]    Create .harness/ in a project (default: the current directory)
                   --mode <learn|pro|custom>   Starting preset (default: learn)
                   --force                     Replace an existing .harness/

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

/** Runs one CLI invocation and returns the exit code. Kept free of process globals so tests can drive it. */
export async function run(argv: string[], io: Io, version = "0.0.0"): Promise<number> {
  try {
    const [command, ...rest] = argv;
    switch (command) {
      case undefined:
      case "-h":
      case "--help":
      case "help":
        io.out(HELP);
        return command === undefined ? 1 : 0;
      case "-v":
      case "--version":
        io.out(version);
        return 0;
      case "init":
        return await init(rest, io);
      default:
        io.err(`Unknown command: ${command}\n\n${HELP}`);
        return 1;
    }
  } catch (err) {
    if (err instanceof StepwiseError || isParseArgsError(err)) {
      io.err(`stepwise: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

async function init(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      force: { type: "boolean", default: false },
    },
  });
  if (positionals.length > 1) throw new StepwiseError("init takes at most one path");
  const mode = parseMode(values.mode);
  const target = positionals[0] ?? ".";
  const root = resolve(io.cwd, target);

  const result = await initHarness(root, { mode, force: values.force });
  const shown = relative(io.cwd, result.harnessDir) || ".harness";
  if (result.createdRepo) io.out(`Initialized a git repository in ${root}`);
  io.out(`Created ${shown}/ (mode: ${result.config.mode})`);
  io.out(`Initial checkpoint ${result.checkpoint.sha.slice(0, 12)} at ${result.checkpoint.ref}`);
  return 0;
}

function parseMode(value: string | undefined): Mode | undefined {
  if (value === undefined) return undefined;
  const parsed = ModeSchema.safeParse(value);
  if (!parsed.success) throw new StepwiseError(`--mode must be one of ${ModeSchema.options.join(", ")}`);
  return parsed.data;
}

/** `node:util` parseArgs throws plain errors tagged with ERR_PARSE_ARGS_* codes for bad flags. */
function isParseArgsError(err: unknown): err is Error {
  return err instanceof Error && "code" in err && typeof err.code === "string" && err.code.startsWith("ERR_PARSE_ARGS");
}

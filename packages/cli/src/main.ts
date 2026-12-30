import { createInterface } from "node:readline/promises";
import { openBrowser } from "./chatgpt-commands.js";
import { run } from "./cli.js";
import { lineWriter } from "./io.js";

/**
 * Runs the `larkcode` command with this process's arguments, terminal and environment, and sets the exit code. Both
 * entry points call it: the `larkcode` bin, and the copy of the CLI bundled in the desktop app.
 */
export async function runCli(version: string): Promise<void> {
  // The first Ctrl-C cancels cleanly (temporary worktrees are removed); a second one exits at once.
  const controller = new AbortController();
  const onInterrupt = (): void => {
    if (controller.signal.aborted) process.exit(130);
    console.error("\nlarkcode: cancelling... (press Ctrl-C again to quit now)");
    controller.abort();
  };
  process.on("SIGINT", onInterrupt);
  // Ending through `exit` stops the project's commands that still run; the signals' own way would leave them behind.
  process.on("SIGTERM", () => process.exit(143));
  process.on("SIGHUP", () => process.exit(129));
  const terminal = { signal: controller.signal, onInterrupt };

  try {
    process.exitCode = await run(
      process.argv.slice(2),
      {
        out: lineWriter(process.stdout),
        err: lineWriter(process.stderr),
        cwd: process.cwd(),
        env: process.env,
        ask: process.stdin.isTTY ? (question) => ask(question, terminal) : undefined,
        askSecret: process.stdin.isTTY ? (question) => askSecret(question, terminal) : undefined,
        readStdin: process.stdin.isTTY ? undefined : readStdin,
        openBrowser: (url) => openBrowser(url, process.platform),
        signal: controller.signal,
        stdoutIsTTY: process.stdout.isTTY === true,
      },
      version,
    );
  } catch (err) {
    // run() already printed every user-actionable error; anything that reaches here is a bug.
    console.error("larkcode: unexpected error. Please report it with the details below.");
    console.error(err);
    process.exitCode = 1;
  }
}

/** How a question on the terminal is cancelled. */
interface Terminal {
  signal: AbortSignal;
  /** Handles Ctrl-C, which reaches the question rather than the process while it waits. */
  onInterrupt: () => void;
}

/** Asks on the terminal; only offered when stdin is one, so piped or CI runs never wait for input. */
async function ask(question: string, terminal: Terminal): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", terminal.onInterrupt);
  try {
    return await rl.question(`${question}\n> `, { signal: terminal.signal });
  } finally {
    rl.close();
  }
}

/** Asks on the terminal without echoing what is typed or pasted; Enter finishes, Ctrl-C cancels. */
async function askSecret(question: string, terminal: Terminal): Promise<string> {
  const { stdin, stdout } = process;
  stdout.write(`${question}\n> `);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (): void => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          finish();
          terminal.onInterrupt();
          reject(new Error("cancelled"));
          return;
        }
        // Backspace or delete removes the last character; anything else (a paste arrives all at once) is kept.
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on("data", onData);
  });
}

/** All of stdin as text; only offered when it isn't a terminal, so nothing waits for typing. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

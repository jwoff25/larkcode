#!/usr/bin/env node
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { run } from "./cli.js";
import { lineWriter } from "./io.js";

function readVersion(): string {
  const pkg: unknown = createRequire(import.meta.url)("../package.json");
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  throw new Error("@stepwise/cli package.json has no version");
}

// The first Ctrl-C cancels cleanly (temporary worktrees are removed); a second one exits at once.
const controller = new AbortController();
function onInterrupt(): void {
  if (controller.signal.aborted) process.exit(130);
  console.error("\nstepwise: cancelling... (press Ctrl-C again to quit now)");
  controller.abort();
}
process.on("SIGINT", onInterrupt);

/** Asks on the terminal; only offered when stdin is one, so piped or CI runs never wait for input. */
async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // While readline owns the terminal, Ctrl-C reaches it rather than the process, so forward it.
  rl.on("SIGINT", onInterrupt);
  try {
    return await rl.question(`${question}\n> `, { signal: controller.signal });
  } finally {
    rl.close();
  }
}

/** Asks on the terminal without echoing what is typed or pasted; Enter finishes, Ctrl-C cancels. */
async function askSecret(question: string): Promise<string> {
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
          onInterrupt();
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

try {
  process.exitCode = await run(
    process.argv.slice(2),
    {
      out: lineWriter(process.stdout),
      err: lineWriter(process.stderr),
      cwd: process.cwd(),
      env: process.env,
      ask: process.stdin.isTTY ? ask : undefined,
      askSecret: process.stdin.isTTY ? askSecret : undefined,
      readStdin: process.stdin.isTTY ? undefined : readStdin,
      signal: controller.signal,
    },
    readVersion(),
  );
} catch (err) {
  // run() already printed every user-actionable error; anything that reaches here is a bug.
  console.error("stepwise: unexpected error. Please report it with the details below.");
  console.error(err);
  process.exitCode = 1;
}

/** Where a CLI run reads its working directory and environment, and writes its output. */
export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
  /** Environment variables; API keys are read from here. */
  env: Readonly<Record<string, string | undefined>>;
  /** The user's home folder, where their own instruction files and skills are. Defaults to the OS's. */
  home?: string;
  /** Replaces the global `fetch` for model calls, for tests. */
  fetch?: typeof globalThis.fetch;
  /**
   * Asks the user a question and returns the answer. Unset when there is no terminal to ask on; commands then
   * carry on without asking.
   */
  ask?: (question: string) => Promise<string>;
  /** Like `ask`, without showing what is typed (for API keys). Unset when there is no terminal. */
  askSecret?: (question: string) => Promise<string>;
  /** Opens a web page in the user's browser. Unset where there is none to open, such as in tests. */
  openBrowser?: (url: string) => Promise<void>;
  /** Reads all of stdin, for commands that take input piped to them (`larkcode hook`). */
  readStdin?: () => Promise<string>;
  /** Cancels long-running work, such as model calls and check commands (Ctrl-C). */
  signal?: AbortSignal;
  /** True when stdout is a terminal a person is reading; decorations such as the bird banner only show then. */
  stdoutIsTTY?: boolean;
}

/**
 * Writes lines to stdout or stderr, and goes quiet once the reader has gone (EPIPE, as with `larkcode plan | head`),
 * so the command still finishes what it started instead of crashing part-way through a step.
 */
export function lineWriter(stream: NodeJS.WritableStream): (line: string) => void {
  let readerGone = false;
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") throw err;
    readerGone = true;
  });
  return (line) => {
    if (!readerGone) stream.write(`${line}\n`);
  };
}

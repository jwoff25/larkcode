import type { PtyProcess, SpawnPty } from "./terminal-host.js";

/** The process id of the first `FakePty`, above any a real system gives out. */
export const FIRST_PID = 10_000_000;

/** A pseudo-terminal for tests: records what it is sent, and prints or exits when the test says so. */
export class FakePty implements PtyProcess {
  readonly written: string[] = [];
  readonly sizes: { cols: number; rows: number }[] = [];
  isKilled = false;
  private dataListeners = new Set<(data: string) => void>();
  private exitListeners = new Set<(event: { exitCode: number }) => void>();

  constructor(
    readonly pid: number,
    readonly file: string,
    readonly args: readonly string[],
    readonly options: Parameters<SpawnPty>[2],
  ) {}

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener);
    return { dispose: () => this.dataListeners.delete(listener) };
  }

  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.add(listener);
    return { dispose: () => this.exitListeners.delete(listener) };
  }

  write(data: string): void {
    this.written.push(data);
  }

  resize(cols: number, rows: number): void {
    this.sizes.push({ cols, rows });
  }

  kill(): void {
    this.isKilled = true;
  }

  /** The shell prints `data`. */
  print(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }

  /** The shell exits with `exitCode`. */
  exit(exitCode: number): void {
    for (const listener of this.exitListeners) listener({ exitCode });
  }
}

/** A `SpawnPty` that starts `FakePty`s, and the ones it started, oldest first. */
export function fakeSpawn(): { spawn: SpawnPty; started: FakePty[] } {
  const started: FakePty[] = [];
  return {
    started,
    spawn: (file, args, options) => {
      const pty = new FakePty(FIRST_PID + started.length, file, args, options);
      started.push(pty);
      return pty;
    },
  };
}

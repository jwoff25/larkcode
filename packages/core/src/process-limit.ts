/**
 * Caps how many tasks run at once; the rest wait their turn, first come first served. Used for child processes: each
 * one holds several file descriptors in this process while it runs, and on macOS `spawn` fails with EBADF once a new
 * descriptor's number reaches OPEN_MAX (10240), so thousands started at once (one git call per file in a large diff)
 * break every spawn until they finish.
 */
export class ProcessLimit {
  private active = 0;
  private highest = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error(`ProcessLimit needs a positive whole number, not ${max}`);
  }

  /** The most tasks that have run at once since this limit was made. */
  get peak(): number {
    return this.highest;
  }

  /** Runs `task` once fewer than `max` tasks are running, and resolves or rejects as it does. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active += 1;
    this.highest = Math.max(this.highest, this.active);
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      // The slot passes straight to the next task, so `active` never dips and lets a newcomer jump the queue.
      if (next) next();
      else this.active -= 1;
    }
  }
}

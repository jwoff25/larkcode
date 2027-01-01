/** How long a chunk that passed its checks may be held back, in milliseconds. */
export interface ReviewLimits {
  /** For the design review's first look, with the page it may have to write to see the chunk at all. */
  designLookMs: number;
  /** From the passed checks to the end of the last fix, when only the design review found something. */
  designMs: number;
  /** The same when the logic review found bugs, and for the logic review itself. */
  totalMs: number;
}

/**
 * The user judges the look of a chunk in the end, so the design review gets little time. A bug is harder to see for
 * them, so its fix gets more. Most reviews with a round of fixes take one to three minutes.
 */
export const REVIEW_LIMITS: ReviewLimits = { designLookMs: 120_000, designMs: 180_000, totalMs: 300_000 };

/**
 * The time the reviews of a chunk and their fixes have. `signal` stops the work when it is over, or when the user stops
 * the step; `isUp` tells the first from the second.
 */
export class ReviewLimit {
  /** Fires when the time is up or the user stops the step. */
  readonly signal: AbortSignal;
  private readonly timeUp = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private startedAt = 0;

  constructor(
    readonly limits: ReviewLimits,
    private readonly userSignal?: AbortSignal,
  ) {
    this.signal = eitherSignal(userSignal, this.timeUp.signal) ?? this.timeUp.signal;
  }

  /** Whether the work was stopped for taking too long, and not by the user. */
  get isUp(): boolean {
    return this.timeUp.signal.aborted && this.userSignal?.aborted !== true;
  }

  /** Starts the clock: the chunk has passed its checks. */
  start(): void {
    this.startedAt = Date.now();
    this.endAfter(this.limits.totalMs);
  }

  /** Leaves only the design review's time, counted from `start`, as nothing else is open. */
  onlyDesignLeft(): void {
    this.endAfter(this.limits.designMs);
  }

  /** Stops the clock. Always call it, or the timer keeps running. */
  stop(): void {
    clearTimeout(this.timer);
  }

  /** The result of `look`, or undefined when it took longer than a design review's first look may, or time is up. */
  async firstLook<T>(look: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const tooLong = new AbortController();
    const timer = setTimeout(() => tooLong.abort(), this.limits.designLookMs);
    try {
      return await look(AbortSignal.any([this.signal, tooLong.signal]));
    } catch (err) {
      // Work that is slow to stop can outlast the reviews' whole time too; only the user stopping the step is a failure.
      if (this.isUp || (tooLong.signal.aborted && !this.signal.aborted)) return undefined;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private endAfter(ms: number): void {
    clearTimeout(this.timer);
    const left = this.startedAt + ms - Date.now();
    if (left <= 0) this.timeUp.abort();
    else this.timer = setTimeout(() => this.timeUp.abort(), left);
  }
}

/** A signal that fires with the first of two, either of which may be missing. */
export function eitherSignal(first: AbortSignal | undefined, second: AbortSignal | undefined): AbortSignal | undefined {
  return first && second ? AbortSignal.any([first, second]) : (first ?? second);
}

/** Both results, once neither is still at work: when one fails, the other may be using the same worktree. */
export async function bothSettled<A, B>(first: Promise<A>, second: Promise<B>): Promise<[A, B]> {
  await Promise.allSettled([first, second]);
  return Promise.all([first, second]);
}

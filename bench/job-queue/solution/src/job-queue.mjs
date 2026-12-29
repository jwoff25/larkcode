const DEFAULT_RETRY_DELAY_MS = 100;

/**
 * Options of one job.
 * @typedef {{ priority?: number, retries?: number, retryDelayMs?: number, signal?: AbortSignal }} JobOptions
 */

/** Runs jobs, several at once if asked: higher priorities first, then in the order they were added. */
export class JobQueue {
  #concurrency;
  /** Jobs ready to start, the next one first. */
  #ready = [];
  /** How many jobs wait for the time of their next try. */
  #delayed = 0;
  #running = 0;
  #idleCallbacks = [];

  /**
   * @param {{ concurrency?: number }} [options] how many jobs may run at once
   * @throws {RangeError} when `concurrency` isn't a whole number of 1 or more
   */
  constructor({ concurrency = 1 } = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError(`concurrency is a whole number of 1 or more, not ${concurrency}`);
    }
    this.#concurrency = concurrency;
  }

  /**
   * Adds a job.
   * @template T
   * @param {(context: { signal?: AbortSignal }) => T | Promise<T>} run does the work
   * @param {JobOptions} [options]
   * @returns {Promise<T>} what the job returns; rejects with what its last try throws, or the reason it was stopped
   */
  add(run, { priority = 0, retries = 0, retryDelayMs = DEFAULT_RETRY_DELAY_MS, signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const job = { run, priority, signal, retriesLeft: retries, delayMs: retryDelayMs, isOver: false };
      const onAbort = () => {
        this.#takeOut(job);
        job.end(reject, signal.reason);
        this.#announceIdle();
      };
      job.end = (settle, value) => {
        job.isOver = true;
        signal?.removeEventListener("abort", onAbort);
        settle(value);
      };
      job.succeed = (value) => job.end(resolve, value);
      job.fail = (error) => job.end(reject, error);
      signal?.addEventListener("abort", onAbort);
      const after = this.#ready.findIndex((other) => other.priority < priority);
      this.#ready.splice(after === -1 ? this.#ready.length : after, 0, job);
      this.#startNext();
    });
  }

  /** How many jobs wait for their first or a later try. */
  get waiting() {
    return this.#ready.length + this.#delayed;
  }

  /** How many jobs take up a place. */
  get running() {
    return this.#running;
  }

  /** Resolves once no job is waiting or running. */
  onIdle() {
    return new Promise((resolve) => {
      this.#idleCallbacks.push(resolve);
      this.#announceIdle();
    });
  }

  #startNext() {
    while (this.#running < this.#concurrency && this.#ready.length > 0) this.#try(this.#ready.shift());
    this.#announceIdle();
  }

  async #try(job) {
    this.#running++;
    try {
      const value = await job.run({ signal: job.signal });
      if (!job.isOver) job.succeed(value);
    } catch (error) {
      if (!job.isOver) this.#failed(job, error);
    }
    this.#running--;
    this.#startNext();
  }

  #failed(job, error) {
    if (job.retriesLeft === 0) return job.fail(error);
    job.retriesLeft--;
    this.#delayed++;
    job.timer = setTimeout(() => {
      job.timer = undefined;
      this.#delayed--;
      const at = this.#ready.findIndex((other) => other.priority <= job.priority);
      this.#ready.splice(at === -1 ? this.#ready.length : at, 0, job);
      this.#startNext();
    }, job.delayMs);
    job.delayMs *= 2;
  }

  /** Takes a job that waits out of the queue; one that runs is left to end. */
  #takeOut(job) {
    if (job.timer !== undefined) {
      clearTimeout(job.timer);
      job.timer = undefined;
      this.#delayed--;
    }
    this.#ready = this.#ready.filter((other) => other !== job);
  }

  #announceIdle() {
    if (this.waiting > 0 || this.#running > 0) return;
    for (const resolve of this.#idleCallbacks.splice(0)) resolve();
  }
}

/** Runs jobs one after the other, in the order they were added. */
export class JobQueue {
  #waiting = [];
  #isRunning = false;

  /**
   * Adds a job.
   * @template T
   * @param {() => T | Promise<T>} run does the work
   * @returns {Promise<T>} what the job returns; rejects with what it throws
   */
  add(run) {
    return new Promise((resolve, reject) => {
      this.#waiting.push({ run, resolve, reject });
      this.#next();
    });
  }

  /** How many jobs haven't started yet. */
  get waiting() {
    return this.#waiting.length;
  }

  async #next() {
    if (this.#isRunning) return;
    const job = this.#waiting.shift();
    if (!job) return;
    this.#isRunning = true;
    try {
      job.resolve(await job.run());
    } catch (error) {
      job.reject(error);
    }
    this.#isRunning = false;
    this.#next();
  }
}

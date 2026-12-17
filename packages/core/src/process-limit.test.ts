import { describe, expect, it } from "vitest";
import { ProcessLimit } from "./process-limit.js";

/** A task that stays running until `finish` is called. */
function pending(): { promise: Promise<void>; finish: () => void } {
  let finish = () => {};
  const promise = new Promise<void>((resolve) => (finish = resolve));
  return { promise, finish };
}

describe("ProcessLimit", () => {
  it("runs at most `max` tasks at once and starts the rest in order as slots free up", async () => {
    const limit = new ProcessLimit(2);
    const tasks = [pending(), pending(), pending(), pending()];
    const started: number[] = [];
    const runs = tasks.map((task, i) =>
      limit.run(async () => {
        started.push(i);
        await task.promise;
        return i;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    tasks[1]?.finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual([0, 1, 2]);
    for (const task of tasks) task.finish();
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3]);
    expect(limit.peak).toBe(2);
  });

  it("frees the slot when a task fails", async () => {
    const limit = new ProcessLimit(1);
    await expect(limit.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await limit.run(async () => "next")).toBe("next");
  });

  it("refuses a limit that isn't a positive whole number", () => {
    expect(() => new ProcessLimit(0)).toThrow("positive whole number");
  });
});

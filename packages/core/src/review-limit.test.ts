import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bothSettled, ReviewLimit } from "./review-limit.js";

const LIMITS = { designLookMs: 10, designMs: 30, totalMs: 50 };

/** Work that only ends when it is stopped. */
const endless = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));

describe("ReviewLimit", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("gives the reviews their time from when the chunk passed its checks, and the design less of it", () => {
    const [both, design] = [new ReviewLimit(LIMITS), new ReviewLimit(LIMITS)];
    vi.advanceTimersByTime(1_000);
    for (const limit of [both, design]) limit.start();
    vi.advanceTimersByTime(20);
    design.onlyDesignLeft();
    vi.advanceTimersByTime(9);
    expect(design.isUp).toBe(false);
    vi.advanceTimersByTime(1);
    expect([design.isUp, both.isUp]).toEqual([true, false]);
    vi.advanceTimersByTime(20);
    expect(both.signal.aborted).toBe(true);
  });

  it("is up at once when the design's time has already passed", () => {
    const limit = new ReviewLimit(LIMITS);
    limit.start();
    vi.advanceTimersByTime(40);
    limit.onlyDesignLeft();
    expect(limit.isUp).toBe(true);
  });

  it("never stops the work once the clock is stopped", () => {
    const limit = new ReviewLimit(LIMITS);
    limit.start();
    limit.stop();
    vi.advanceTimersByTime(1_000);
    expect(limit.signal.aborted).toBe(false);
  });

  it("doesn't take the user stopping the step for the time being up", async () => {
    const user = new AbortController();
    const limit = new ReviewLimit(LIMITS, user.signal);
    limit.start();
    const looking = expect(limit.firstLook(endless)).rejects.toThrow("stopped");
    user.abort();
    await looking;
    expect([limit.signal.aborted, limit.isUp]).toEqual([true, false]);
  });

  it("gives up on a first look that is still stopping when all the time is up", async () => {
    const limit = new ReviewLimit(LIMITS);
    limit.start();
    limit.onlyDesignLeft();
    const slowToStop = (signal: AbortSignal) => endless(signal).catch(() => endless(limit.signal));
    const looking = limit.firstLook(slowToStop);
    await vi.advanceTimersByTimeAsync(30);
    expect(await looking).toBeUndefined();
    expect(limit.isUp).toBe(true);
  });

  it("gives up on a first look that takes too long, and nothing else with it", async () => {
    const limit = new ReviewLimit(LIMITS);
    limit.start();
    const looking = limit.firstLook(endless);
    await vi.advanceTimersByTimeAsync(10);
    expect(await looking).toBeUndefined();
    expect(limit.signal.aborted).toBe(false);
    await expect(limit.firstLook(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
  });
});

describe("bothSettled", () => {
  it("waits for the other when one fails", async () => {
    let isDone = false;
    const slow = new Promise<void>((resolve) => setTimeout(resolve, 20)).then(() => {
      isDone = true;
    });
    await expect(bothSettled(Promise.reject(new Error("no")), slow)).rejects.toThrow("no");
    expect(isDone).toBe(true);
  });
});

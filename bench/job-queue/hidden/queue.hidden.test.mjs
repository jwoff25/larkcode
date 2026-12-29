import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { JobQueue } from "../src/job-queue.mjs";

/** A job the test ends by hand. */
function job() {
  const { promise, resolve, reject } = Promise.withResolvers();
  const state = {
    calls: 0,
    run() {
      state.calls++;
      return promise;
    },
    resolve,
    reject,
  };
  return state;
}
const tick = () => sleep(5);
const failing = (times, value = "done") => {
  let calls = 0;
  return async () => {
    if (calls++ < times) throw new Error(`try ${calls}`);
    return value;
  };
};

for (const concurrency of [0, -1, 1.5, Number.NaN, "2", null]) {
  test(`refuses a concurrency of ${JSON.stringify(concurrency)}`, () => {
    assert.throws(() => new JobQueue({ concurrency }), RangeError);
  });
}

test("runs as many as it may at once, one by default", async () => {
  for (const [queue, most] of [
    [new JobQueue(), 1],
    [new JobQueue({}), 1],
    [new JobQueue({ concurrency: 3 }), 3],
  ]) {
    let now = 0;
    let peak = 0;
    const run = async () => {
      peak = Math.max(peak, ++now);
      await sleep(2);
      now--;
    };
    await Promise.all(Array.from({ length: 8 }, () => queue.add(run)));
    assert.equal(peak, most);
  }
});

test("starts higher priorities first and keeps the order within one", async () => {
  const queue = new JobQueue();
  const order = [];
  const first = job();
  const all = [queue.add(first.run)];
  for (const [name, priority] of [
    ["a", undefined],
    ["low", -1],
    ["b", 0],
    ["high", 5],
    ["c", 0],
  ]) {
    all.push(queue.add(() => order.push(name), { priority }));
  }
  first.resolve();
  await Promise.all(all);
  assert.deepEqual(order, ["high", "a", "b", "c", "low"]);
});

test("tries again as often as asked, then gives the last error", async () => {
  const queue = new JobQueue();
  assert.equal(await queue.add(failing(2), { retries: 2, retryDelayMs: 1 }), "done");
  await assert.rejects(queue.add(failing(9), { retries: 2, retryDelayMs: 1 }), /try 3/);
  await assert.rejects(queue.add(failing(9)), /try 1/);
});

test("waits twice as long before each new try", async () => {
  const starts = [];
  const run = () => {
    starts.push(performance.now());
    throw new Error("no");
  };
  await assert.rejects(new JobQueue().add(run, { retries: 3, retryDelayMs: 40 }), /no/);
  const waits = starts.slice(1).map((at, i) => at - starts[i]);
  for (const [i, least] of [38, 78, 158].entries()) assert.ok(waits[i] >= least && waits[i] < least * 1.9, `${waits}`);
});

test("lets others run while a job waits for another try, then puts it first in its priority", async () => {
  const queue = new JobQueue();
  const order = [];
  let calls = 0;
  const retried = queue.add(
    () => {
      order.push(`retried ${++calls}`);
      if (calls === 1) throw new Error("once");
    },
    { retries: 1, retryDelayMs: 20 },
  );
  const slow = job();
  const others = [
    queue.add(() => {
      order.push("slow");
      return slow.run();
    }),
    queue.add(() => order.push("same")),
    queue.add(() => order.push("high"), { priority: 1 }),
  ];
  await tick();
  assert.equal(queue.running, 1);
  await sleep(40);
  slow.resolve();
  await Promise.all([retried, ...others]);
  assert.deepEqual(
    order.filter((name) => name !== "high"),
    ["retried 1", "slow", "retried 2", "same"],
  );
});

test("a job stopped while it waits never starts, and the reason comes through", async () => {
  const queue = new JobQueue();
  const first = job();
  const running = queue.add(first.run);
  const controller = new AbortController();
  const second = job();
  const stopped = queue.add(second.run, { signal: controller.signal });
  assert.equal(queue.waiting, 1);
  controller.abort("changed my mind");
  await assert.rejects(stopped, (reason) => reason === "changed my mind");
  assert.equal(queue.waiting, 0);
  first.resolve();
  await running;
  await tick();
  assert.equal(second.calls, 0);
});

test("a signal that is already aborted never starts the job", async () => {
  let calls = 0;
  const run = () => calls++;
  await assert.rejects(new JobQueue().add(run, { signal: AbortSignal.abort("early") }), (r) => r === "early");
  await tick();
  assert.equal(calls, 0);
});

test("a job stopped while it runs rejects at once but keeps its place until it ends", async () => {
  const queue = new JobQueue();
  const controller = new AbortController();
  const [first, second] = [job(), job()];
  const stopped = queue.add(first.run, { signal: controller.signal, retries: 3, retryDelayMs: 1 });
  const waiting = queue.add(second.run);
  await tick();
  controller.abort("stop");
  await assert.rejects(stopped, (reason) => reason === "stop");
  await tick();
  assert.deepEqual([queue.running, second.calls], [1, 0]);
  first.reject(new Error("stopped"));
  await tick();
  assert.deepEqual([first.calls, second.calls], [1, 1]);
  second.resolve("ok");
  assert.equal(await waiting, "ok");
});

test("a job stopped between two tries rejects right away and isn't tried again", async () => {
  const queue = new JobQueue();
  const controller = new AbortController();
  let calls = 0;
  const run = () => {
    calls++;
    throw new Error("no");
  };
  const stopped = queue.add(run, { retries: 5, retryDelayMs: 60, signal: controller.signal });
  stopped.catch(() => {});
  await tick();
  assert.deepEqual([queue.waiting, queue.running], [1, 0]);
  controller.abort("stop");
  const at = performance.now();
  await assert.rejects(stopped, (reason) => reason === "stop");
  assert.ok(performance.now() - at < 30);
  await queue.onIdle();
  await sleep(90);
  assert.equal(calls, 1);
});

test("gives the job its signal", async () => {
  const { signal } = new AbortController();
  assert.equal(await new JobQueue().add((given) => given.signal, { signal }), signal);
  assert.equal(await new JobQueue().add((given) => given.signal), undefined);
});

test("says when it is idle, also after failures and waits between tries", async () => {
  const queue = new JobQueue({ concurrency: 2 });
  await queue.onIdle();
  let isDone = false;
  queue.add(failing(2), { retries: 2, retryDelayMs: 10 }).then(() => {
    isDone = true;
  });
  queue.add(failing(1)).catch(() => {});
  await Promise.all([queue.onIdle(), queue.onIdle()]);
  await tick();
  assert.ok(isDone);
  assert.deepEqual([queue.waiting, queue.running], [0, 0]);
});

test("leaves no listener on the signal", async () => {
  const { signal } = new AbortController();
  const queue = new JobQueue();
  await queue.add(failing(1), { signal, retries: 1, retryDelayMs: 1 });
  await queue.add(failing(5), { signal }).catch(() => {});
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("leaves no timer behind when a waiting job is stopped", () => {
  const script = `
    import { JobQueue } from "./src/job-queue.mjs";
    const controller = new AbortController();
    const run = () => { throw new Error("no"); };
    new JobQueue().add(run, { retries: 1, retryDelayMs: 60_000, signal: controller.signal }).catch(() => {});
    setTimeout(() => controller.abort(), 20);
  `;
  const { status, signal } = spawnSync("node", ["--input-type=module", "-e", script], { timeout: 5_000 });
  assert.deepEqual([status, signal], [0, null]);
});

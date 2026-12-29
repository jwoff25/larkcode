import assert from "node:assert/strict";
import { test } from "node:test";
import { JobQueue } from "../src/job-queue.mjs";
import { makeThumbnails } from "../src/thumbnails.mjs";

test("runs jobs in order and goes on after one fails", async () => {
  const queue = new JobQueue();
  const done = [];
  const failing = queue.add(() => Promise.reject(new Error("broken")));
  const second = queue.add(async () => done.push("second"));
  const third = queue.add(async () => done.push("third"));
  await assert.rejects(failing, /broken/);
  await Promise.all([second, third]);
  assert.deepEqual(done, ["second", "third"]);
});

test("makes thumbnails in order", async () => {
  assert.deepEqual(await makeThumbnails(["a", "b"], async (picture) => `${picture}.small`), ["a.small", "b.small"]);
});

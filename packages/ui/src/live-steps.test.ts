import { describe, expect, it } from "vitest";
import { isRunningStep } from "./chat/turn-view.js";
import { type LiveStep, withProgress } from "./use-session.js";

describe("withProgress", () => {
  it("adds a line for each new step, and rewrites a keyed line in place, keeping when it started", () => {
    let steps: LiveStep[] = [];
    steps = withProgress(steps, { message: "Building..." }, 1);
    steps = withProgress(steps, { key: "model:1", message: "Waiting for the chunker..." }, 2);
    steps = withProgress(steps, { message: "Building..." }, 3);
    steps = withProgress(steps, { key: "model:1", message: "Chunker answered in 4s", done: true }, 6);

    expect(steps).toEqual([
      { text: "Building...", startedAt: 1 },
      { text: "Chunker answered in 4s", key: "model:1", done: true, startedAt: 2 },
      { text: "Building...", startedAt: 3 },
    ]);
  });

  it("keeps only the latest lines", () => {
    let steps: LiveStep[] = [];
    for (let i = 0; i < 4; i++) steps = withProgress(steps, { message: `step ${i}` }, i, 3);
    expect(steps.map((s) => s.text)).toEqual(["step 1", "step 2", "step 3"]);
  });
});

describe("isRunningStep", () => {
  const steps: LiveStep[] = [
    { text: "Writing the chunk...", startedAt: 0 },
    { text: "Running `npm test`...", key: "check:1", startedAt: 1 },
    { text: "`npm run build` passed in 2s", key: "check:2", done: true, startedAt: 2 },
    { text: "Explaining it...", startedAt: 3 },
  ];

  it("counts a keyed step until it is done, and otherwise only the latest step", () => {
    expect(steps.map((_, i) => isRunningStep(steps, i))).toEqual([false, true, false, true]);
  });
});

import { describe, expect, it } from "vitest";
import { isRunningStep, stepRuns } from "./chat/turn-view.js";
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

describe("withProgress notes", () => {
  it("marks notes, and keeps every note when old steps are dropped", () => {
    let steps: LiveStep[] = [];
    steps = withProgress(
      steps,
      { key: "note-1", message: "The install fails here too.", done: true, note: true },
      0,
      2,
    );
    for (let i = 0; i < 3; i++) steps = withProgress(steps, { message: `step ${i}` }, i + 1, 2);
    expect(steps).toEqual([
      { text: "The install fails here too.", key: "note-1", done: true, isNote: true, startedAt: 0 },
      { text: "step 1", startedAt: 2 },
      { text: "step 2", startedAt: 3 },
    ]);
  });
});

describe("stepRuns", () => {
  it("puts each note on its own and groups the steps between them, keeping their indexes", () => {
    const runs = stepRuns(["a", "N1", "b", "c", "N2"], (item) => item.startsWith("N"));
    expect(runs).toEqual([
      { type: "steps", items: [{ item: "a", index: 0 }] },
      { type: "note", item: "N1", index: 1 },
      {
        type: "steps",
        items: [
          { item: "b", index: 2 },
          { item: "c", index: 3 },
        ],
      },
      { type: "note", item: "N2", index: 4 },
    ]);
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

describe("isRunningStep with notes", () => {
  it("never counts a note, and still counts the latest step when a note follows it", () => {
    const steps: LiveStep[] = [
      { text: "Running `npm install`...", startedAt: 0 },
      {
        text: "The install fails here too, so I'm asking for a fix.",
        key: "note-1",
        done: true,
        isNote: true,
        startedAt: 1,
      },
    ];
    expect(steps.map((_, i) => isRunningStep(steps, i))).toEqual([true, false]);
  });
});

import { describe, expect, it } from "vitest";
import { ACTIVITY_UPDATE_INTERVAL_MS, activityPrinter, openNotePrinter } from "./activity-printer.js";

describe("activityPrinter", () => {
  it("prints a sub-step when it starts and ends, and a running one's updates at most every interval", () => {
    const out: string[] = [];
    let now = 0;
    const print = activityPrinter({ out: (line) => out.push(line) }, () => now);

    print({ key: "model:1", message: "Waiting for the chunker (qwen3.8-max)..." });
    now += 1_000;
    print({ key: "model:1", message: "Chunker (qwen3.8-max) is writing its answer: 100 characters so far" });
    print({ key: "check:2", message: "Running `npm test` (test)..." });
    now += ACTIVITY_UPDATE_INTERVAL_MS;
    print({ key: "model:1", message: "Chunker (qwen3.8-max) is writing its answer: 9,000 characters so far" });
    print({ key: "model:1", message: "Chunker (qwen3.8-max) answered in 16s", done: true });

    expect(out).toEqual([
      "  · Waiting for the chunker (qwen3.8-max)...",
      "  · Running `npm test` (test)...",
      "  · Chunker (qwen3.8-max) is writing its answer: 9,000 characters so far",
      "  · Chunker (qwen3.8-max) answered in 16s",
    ]);
  });

  it("prints a note as a plain line, without the bullet of a sub-step", () => {
    const lines: string[] = [];
    const print = activityPrinter({ out: (line) => lines.push(line) }, () => 0);
    print({ key: "note-1", message: "You changed 2 files, so I'm reviewing them.", done: true, isNote: true });
    expect(lines).toEqual(["You changed 2 files, so I'm reviewing them."]);
  });
});

describe("openNotePrinter", () => {
  it("prints what is still open and leaves out sub-steps and other notes", () => {
    const errors: string[] = [];
    const print = openNotePrinter({ err: (line) => errors.push(line) });
    print({ key: "model:1", message: "Waiting for the chunker (qwen3.8-max)..." });
    print({ key: "note-1", message: "The design review found one thing to fix.", done: true, isNote: true });
    print({ key: "note-2", message: "Still open: the button is cut off.", done: true, isNote: true, isOpen: true });
    expect(errors).toEqual(["Still open: the button is cut off."]);
  });
});

import { describe, expect, it } from "vitest";
import { describeProgress, isWarningEvent } from "./progress-messages.js";

const chunk = {
  id: "002",
  title: "Parse flags",
  intent: "Adds parseArgs.",
  files: ["src/flags.ts"],
  estLines: 30,
  dependsOn: [],
  verify: "npm test",
  status: "pending" as const,
  attempts: [],
  boilerplate: false,
};

describe("describeProgress", () => {
  it("describes each kind of step in one line", () => {
    expect(describeProgress({ type: "plan-writing", round: 1 })).toBe("Planning the chunks...");
    expect(describeProgress({ type: "plan-checking", chunkId: "003", title: "Save drafts on exit", total: 5 })).toBe(
      'Building after "Save drafts on exit"...',
    );
    expect(describeProgress({ type: "chunk-preparing", chunk, position: 2, total: 5, source: "alternative" })).toBe(
      'Writing a different approach to "Parse flags"...',
    );
    const fixing = { ...chunk, attempts: [{ summary: "Adds parseArgs.", reason: "crashes", kind: "fix" as const }] };
    expect(
      describeProgress({ type: "chunk-preparing", chunk: fixing, position: 2, total: 5, source: "alternative" }),
    ).toBe('Fixing "Parse flags"...');
    expect(describeProgress({ type: "edits-classifying", hunkCount: 1 })).toBe(
      "You edited the chunk. Reviewing your edits (1 change)...",
    );
    expect(describeProgress({ type: "answer-key-failed", round: 1, problem: "build failed\nat line 3" })).toBe(
      "build failed",
    );
  });

  it("keeps the line budget to itself, but warns when a check failed and the plan went on", () => {
    const event = {
      type: "plan-oversize" as const,
      chunks: [{ id: "019", lines: 328, limit: 70, message: "Chunk 019 changes 328 lines..." }],
      message: "Chunk 019 (328 lines, budget 70) is over the line budget, so it is bigger than usual.",
    };
    expect(describeProgress(event)).toBeUndefined();
    expect(isWarningEvent(event)).toBe(false);
    expect(isWarningEvent({ type: "plan-failed", round: 1, issues: [] })).toBe(false);
    const unchecked = { type: "plan-unchecked" as const, chunkId: "009", message: "After chunk 009 ..." };
    expect(describeProgress(unchecked)).toBe("After chunk 009 ...");
    expect(isWarningEvent(unchecked)).toBe(true);
    expect(isWarningEvent({ type: "answer-key-unchecked", message: "x" })).toBe(true);
    // A check the project already failed (an npm install that can't resolve) is the user's to fix: it goes in the reply.
    expect(isWarningEvent({ type: "chunk-preexisting-failure", message: "Setup already failed..." })).toBe(true);
  });

  it("skips steps that aren't worth showing", () => {
    expect(describeProgress({ type: "chunk-rewriting", round: 1 })).toBeUndefined();
    expect(describeProgress({ type: "plan-failed", round: 1, issues: [] })).toBeUndefined();
  });
});

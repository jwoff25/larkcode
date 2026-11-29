import { describe, expect, it } from "vitest";
import { describeProgress } from "./progress-messages.js";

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
    expect(describeProgress({ type: "plan-checking", chunkId: "003", total: 5 })).toBe("Building after chunk 003...");
    expect(describeProgress({ type: "chunk-preparing", chunk, position: 2, total: 5, source: "alternative" })).toBe(
      "Writing a different approach to chunk 002 of 5: Parse flags...",
    );
    expect(describeProgress({ type: "edits-classifying", hunkCount: 1 })).toBe(
      "You edited the chunk. Reviewing your edits (1 change)...",
    );
    expect(describeProgress({ type: "answer-key-failed", round: 1, problem: "build failed\nat line 3" })).toBe(
      "build failed",
    );
  });

  it("skips steps that aren't worth showing", () => {
    expect(describeProgress({ type: "chunk-rewriting", round: 1 })).toBeUndefined();
    expect(describeProgress({ type: "plan-failed", round: 1, issues: [] })).toBeUndefined();
  });
});

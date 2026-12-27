import { describe, expect, it } from "vitest";
import type { ChatToolResult } from "./chat-tools.js";
import { fitToolResults } from "./tool-results.js";

const result = (output: string): ChatToolResult => ({
  call: { tool: "read", path: "a.ts", command: [] },
  status: "done",
  output,
});

describe("fitToolResults", () => {
  it("leaves results that fit as they are", () => {
    const results = [result("one"), result("two")];
    expect(fitToolResults(results, 100)).toEqual(results);
  });

  it("keeps the newest whole and cuts the older ones", () => {
    const newest = result("n".repeat(720));
    const [first, second] = fitToolResults([result("o".repeat(3_600)), newest], 300);

    expect(second).toBe(newest);
    expect(first?.output).toMatch(/^o{360}\n\[\.\.\. cut/);
  });
});

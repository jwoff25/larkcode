import { describe, expect, it } from "vitest";
import { isNewFile } from "./chunk.js";
import { FileSummariesSchema } from "./file-summaries.js";

describe("FileSummariesSchema", () => {
  const entry = { file: "src/a.ts", summary: "Adds numbers.", contentHash: "a".repeat(64) };

  it("accepts saved summaries", () => {
    expect(FileSummariesSchema.parse({ files: [entry] })).toEqual({ files: [entry] });
  });

  it.each([
    ["a path outside the project", { file: "../a.ts" }],
    ["an empty summary", { summary: "" }],
    ["something that isn't a hash", { contentHash: "abc" }],
  ])("rejects %s", (_name, change) => {
    expect(FileSummariesSchema.safeParse({ files: [{ ...entry, ...change }] }).success).toBe(false);
  });
});

describe("isNewFile", () => {
  it.each([
    ["an added file", "--- /dev/null\n+++ b/a\n@@ -0,0 +1 @@\n+a\n", true],
    ["an added empty file", "diff --git a/a b/a\nnew file mode 100644\nindex 0000000..e69de29\n", true],
    ["a changed file", "--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n", false],
    [
      "a changed file whose removed line reads like a header",
      "--- a/a\n+++ b/a\n@@ -1 +0,0 @@\n--- /dev/null\n",
      false,
    ],
  ])("tells %s", (_name, patch, expected) => {
    expect(isNewFile(patch)).toBe(expected);
  });
});

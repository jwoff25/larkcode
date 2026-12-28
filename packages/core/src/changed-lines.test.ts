import { describe, expect, it } from "vitest";
import { linesAround, markChanges } from "./changed-lines.js";

const header = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n";

describe("markChanges", () => {
  it("marks added and removed lines across hunks, at the file's end too", () => {
    const patch = `${header}@@ -1,2 +1,2 @@\n-old\n+new\n b\n@@ -9,2 +9 @@\n i\n-j\n\\ No newline at end of file\n`;
    const content = "new\nb\nc\nd\ne\nf\ng\nh\ni\n";
    expect(markChanges({ content, patch }, false)?.split("\n")).toEqual([
      "- old",
      "+ new",
      ...["b", "c", "d", "e", "f", "g", "h", "i"].map((line) => `  ${line}`),
      "- j",
    ]);
  });

  it("places lines a hunk only takes out", () => {
    const patch = `${header}@@ -2 +1,0 @@\n-gone\n`;
    expect(markChanges({ content: "a\nb\n", patch }, false)).toBe("  a\n- gone\n  b");
  });

  it("gives up on a diff without lines", () => {
    expect(markChanges({ content: "x", patch: `${header}Binary files differ\n` }, true)).toBeUndefined();
  });
});

describe("linesAround", () => {
  it("keeps added and unchanged lines, not removed ones or the header", () => {
    expect(linesAround(`${header}@@ -1,2 +1,2 @@ x\n-old\n+new\n b\n`)).toBe("new\nb");
    expect(linesAround("")).toBe("");
  });
});

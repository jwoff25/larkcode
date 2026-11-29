import { describe, expect, it } from "vitest";
import { splitHunks } from "./hunks.js";

const HEADER = "diff --git a/src/a.ts b/src/a.ts\nindex 1111111..2222222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n";

describe("splitHunks", () => {
  it("returns no hunks for no diffs", () => {
    expect(splitHunks([])).toEqual([]);
  });

  it("splits a file's diff at each @@ line, keeping the file header on every hunk", () => {
    const patch = `${HEADER}@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -10 +10 @@\n-x\n+y\n`;

    expect(splitHunks([{ file: "src/a.ts", patch }])).toEqual([
      { id: "h1", file: "src/a.ts", patch: `${HEADER}@@ -1,2 +1,2 @@\n-a\n+A\n b\n` },
      { id: "h2", file: "src/a.ts", patch: `${HEADER}@@ -10 +10 @@\n-x\n+y\n` },
    ]);
  });

  it("numbers hunks across files in order", () => {
    const b = "diff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+b\n";

    const hunks = splitHunks([
      { file: "src/a.ts", patch: `${HEADER}@@ -1 +1 @@\n-a\n+A\n` },
      { file: "b.txt", patch: b },
    ]);

    expect(hunks.map((h) => [h.id, h.file])).toEqual([
      ["h1", "src/a.ts"],
      ["h2", "b.txt"],
    ]);
    expect(hunks[1]?.patch).toBe(b);
  });

  it("keeps a diff without @@ hunks, such as a binary file, as one hunk", () => {
    const patch =
      "diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\n";

    expect(splitHunks([{ file: "logo.png", patch }])).toEqual([{ id: "h1", file: "logo.png", patch }]);
  });
});

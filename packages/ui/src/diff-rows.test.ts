import { describe, expect, it } from "vitest";
import { countChanges, newLineOf, oldSideOf, parseDiffRows } from "./diff-rows.js";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 export { a };
@@ -10,2 +11,2 @@ function f() {
-  return 1;
+  return 2;
 }
\\ No newline at end of file
`;

describe("parseDiffRows", () => {
  it("numbers context, added and removed lines from each hunk header", () => {
    expect(parseDiffRows(PATCH)).toEqual([
      { kind: "hunk", text: "@@ -1,3 +1,4 @@" },
      { kind: "context", text: "const a = 1;", oldLine: 1, newLine: 1 },
      { kind: "removed", text: "const b = 2;", oldLine: 2 },
      { kind: "added", text: "const b = 3;", newLine: 2 },
      { kind: "added", text: "const c = 4;", newLine: 3 },
      { kind: "context", text: "export { a };", oldLine: 3, newLine: 4 },
      { kind: "hunk", text: "@@ -10,2 +11,2 @@ function f() {" },
      { kind: "removed", text: "  return 1;", oldLine: 10 },
      { kind: "added", text: "  return 2;", newLine: 11 },
      { kind: "context", text: "}", oldLine: 11, newLine: 12 },
    ]);
  });

  it("reads a new file's diff, with Windows line endings", () => {
    const patch = "--- /dev/null\r\n+++ b/x.md\r\n@@ -0,0 +1,2 @@\r\n+# Title\r\n+héllo\r\n";

    expect(parseDiffRows(patch)).toEqual([
      { kind: "hunk", text: "@@ -0,0 +1,2 @@" },
      { kind: "added", text: "# Title", newLine: 1 },
      { kind: "added", text: "héllo", newLine: 2 },
    ]);
  });

  it("returns no rows for an empty patch", () => {
    expect(parseDiffRows("")).toEqual([]);
  });
});

describe("newLineOf and countChanges", () => {
  it("gives new-file line numbers only for rows in the new file, and counts the changes", () => {
    const rows = parseDiffRows(PATCH);

    expect(rows.map(newLineOf)).toEqual([undefined, 1, undefined, 2, 3, 4, undefined, undefined, 11, 12]);
    expect(countChanges(rows)).toEqual({ added: 3, removed: 2 });
  });
});

describe("oldSideOf", () => {
  it("joins the context and removed rows, with their old line numbers", () => {
    const rows = parseDiffRows("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -9,1 +9,0 @@\n-z\n");

    expect(oldSideOf(rows)).toEqual({ text: "a\nb\nc\nz", lines: [1, 2, 3, 9] });
  });

  it("is empty when nothing is removed", () => {
    expect(oldSideOf(parseDiffRows("@@ -1 +1,2 @@\n a\n+b\n"))).toEqual({ text: "", lines: [] });
  });
});

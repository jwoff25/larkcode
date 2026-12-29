import { describe, expect, it } from "vitest";
import { generatedDiffSummary, isGeneratedFile, isGeneratedPath, looksMinified } from "./generated-files.js";

describe("generated files", () => {
  it.each([
    "package-lock.json",
    "web/pnpm-lock.yaml",
    "Cargo.lock",
    "go.sum",
    "Gemfile.lock",
    "poetry.lock",
    "static/app.min.js",
    "static/app.js.map",
    "client/dist/index.html",
    "coverage/lcov.info",
    "next-env.d.ts",
    "web/tsconfig.tsbuildinfo",
  ])("treats %s as generated", (path) => {
    expect(isGeneratedPath(path)).toBe(true);
  });

  it.each(["package.json", "src/index.ts", "go.mod", "requirements.txt", "docs/distribution.md"])(
    "treats %s as written by people",
    (path) => {
      expect(isGeneratedPath(path)).toBe(false);
    },
  );

  it("recognises minified code by its long lines, whatever its name", () => {
    expect(looksMinified(`var a=${"b+".repeat(400)}1;`)).toBe(true);
    expect(looksMinified("const a = 1;\nconst b = 2;\n")).toBe(false);
    expect(looksMinified("")).toBe(false);
    expect(isGeneratedFile("public/bundle.js", `!function(){${"x;".repeat(500)}}();`)).toBe(true);
  });

  it("summarises a generated file's diff by its header and line counts", () => {
    const patch =
      "diff --git a/package-lock.json b/package-lock.json\nindex 1..2 100644\n--- a/package-lock.json\n" +
      '+++ b/package-lock.json\n@@ -1,2 +1,3 @@\n {\n-  "a": 1\n+  "a": 2,\n+  "b": 3\n';

    expect(generatedDiffSummary("package-lock.json", patch)).toBe(
      "diff --git a/package-lock.json b/package-lock.json\nindex 1..2 100644\n--- a/package-lock.json\n" +
        "+++ b/package-lock.json\n[package-lock.json is generated (a lockfile, minified code or build output): 2 lines " +
        "added, 1 removed; contents not shown]\n",
    );
  });
});

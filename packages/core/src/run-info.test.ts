import { describe, expect, it } from "vitest";
import { collectRunInfo, isRunFile, MAX_LISTED_PATHS, MAX_RUN_FILE_CHARS, runFileContent } from "./run-info.js";

describe("run info for manual test prerequisites", () => {
  it("finds the files that say how a project is built and run, in any language", () => {
    for (const path of [
      "package.json",
      "web/package.json",
      "Makefile",
      "README.md",
      "Cargo.toml",
      "go.mod",
      "pyproject.toml",
      "manage.py",
      "CMakeLists.txt",
      "src/App/App.csproj",
      "docker-compose.yml",
      "Procfile",
    ]) {
      expect(isRunFile(path), path).toBe(true);
    }
    for (const path of [
      "src/index.ts",
      "node_modules/x/package.json",
      ".harness/config.json",
      "a/b/c/package.json",
      "dist/package.json",
    ]) {
      expect(isRunFile(path), path).toBe(false);
    }
  });

  it("shows only a package.json's run fields and cuts long files", () => {
    const manifest = JSON.stringify({ name: "app", scripts: { dev: "vite" }, dependencies: { react: "19" } });
    expect(JSON.parse(runFileContent("package.json", manifest))).toEqual({ name: "app", scripts: { dev: "vite" } });
    expect(runFileContent("package.json", "{ not json")).toBe("{ not json");
    const long = runFileContent("README.md", "x".repeat(MAX_RUN_FILE_CHARS + 50));
    expect(long).toHaveLength(MAX_RUN_FILE_CHARS + "\n…(cut)".length);
  });

  it("reads shallow run files first and lists the project's files, leaving out dependencies", async () => {
    const paths = [
      "web/package.json",
      "package.json",
      "src/main.c",
      "node_modules/x/index.js",
      "gone/Makefile",
      ...Array.from({ length: MAX_LISTED_PATHS + 5 }, (_, i) => `src/f${i}.c`),
    ];
    const info = await collectRunInfo(paths, async (path) => (path === "gone/Makefile" ? undefined : `${path}!`));
    expect(info.runFiles.map((file) => file.path)).toEqual(["package.json", "web/package.json"]);
    expect(info.paths).toHaveLength(MAX_LISTED_PATHS);
    expect(info.paths).not.toContain("node_modules/x/index.js");
    expect(info.morePaths).toBe(9);
  });
});

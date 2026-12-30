import { describe, expect, it } from "vitest";
import { fileKind, isTestFile } from "./file-kind.js";

describe("fileKind", () => {
  it.each([
    "src/engine.test.ts",
    "src/engine.spec.js",
    "web/__tests__/app.tsx",
    "pkg/server_test.go",
    "test.mjs",
    "shop/tests.py",
    "demo/src/tests.rs",
    "src/parser_tests.rs",
    "tests/test_engine.py",
    "app/test_engine.py",
    "src/test/java/com/acme/EngineTest.java",
    "app/src/main/kotlin/EngineTests.kt",
    "spec/models/user_spec.rb",
    "tests/fixtures/round.json",
  ])("calls %s a test", (path) => {
    expect(fileKind(path)).toBe("test");
    expect(isTestFile(path)).toBe(true);
  });

  it.each([
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.build.json",
    "build.gradle.kts",
    "pom.xml",
    "Cargo.toml",
    "go.mod",
    "requirements-dev.txt",
    "Makefile",
    "Dockerfile",
    ".gitignore",
    ".env.example",
    "vite.config.ts",
    ".eslintrc.cjs",
    ".github/workflows/ci.yml",
    "src/main/resources/application.properties",
    "public/index.html",
    "assets/logo.png",
    "README.md",
  ])("calls %s config", (path) => {
    expect(fileKind(path)).toBe("config");
  });

  it.each([
    "src/engine.ts",
    "src/main/java/com/acme/Engine.java",
    "app/views.py",
    "cmd/server/main.go",
    "src/lib.rs",
    "web/App.tsx",
    "src/styles.css",
    "src/contest.ts",
    "src/latest.py",
  ])("calls %s code", (path) => {
    expect(fileKind(path)).toBe("code");
    expect(isTestFile(path)).toBe(false);
  });
});

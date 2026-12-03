import { defineConfig } from "vitest/config";

// Windows starts processes far more slowly: every git call costs ~20x what it does on Linux, so the git-driven tests
// get much longer there.
const windows = process.platform === "win32";

// Vitest only discovers a default export here. The session-service tests drive whole sessions with real git
// checkpoints, which take longer than Vitest's 5 s default on the slower macOS CI runners.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    setupFiles: ["./src/main/test-setup.ts"],
    testTimeout: windows ? 180_000 : 30_000,
    hookTimeout: windows ? 60_000 : 10_000,
  },
});

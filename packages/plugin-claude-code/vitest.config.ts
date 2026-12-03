import { defineConfig } from "vitest/config";

// Windows starts processes far more slowly: every git call costs ~20x what it does on Linux, so the git-driven tests
// get much longer there.
const windows = process.platform === "win32";

// Vitest only discovers a default export here.
export default defineConfig({
  test: {
    // Each test starts Node (and git) a few times: ~1.5s alone, but past the 5s default when turbo runs every
    // package's suite at once on a busy machine.
    testTimeout: windows ? 180_000 : 20_000,
    hookTimeout: windows ? 60_000 : 10_000,
  },
});

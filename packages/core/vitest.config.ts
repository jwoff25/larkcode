import { defineConfig } from "vitest/config";

// Windows starts processes far more slowly: every git call costs ~20x what it does on Linux, so the git-driven tests
// get much longer there.
const windows = process.platform === "win32";
// GitHub's Macs are slow when every package's suite runs at once: a test that takes 2s alone has taken 20s there.
const mac = process.platform === "darwin";

// Vitest only discovers a default export here.
export default defineConfig({
  test: {
    setupFiles: ["./src/test-setup.ts"],
    // Integration tests drive real git in temp repos; ~2s alone, but well past the 5s default when turbo runs every
    // package's suite at once on a busy machine.
    testTimeout: windows ? 180_000 : mac ? 60_000 : 20_000,
    hookTimeout: windows ? 60_000 : 10_000,
  },
});

import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here.
export default defineConfig({
  test: {
    // Each test starts Node (and git) a few times: ~1.5s alone, but past the 5s default when turbo runs every
    // package's suite at once on a busy machine.
    testTimeout: 20_000,
  },
});

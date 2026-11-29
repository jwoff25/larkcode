import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here.
export default defineConfig({
  test: {
    setupFiles: ["./src/test-setup.ts"],
    // Integration tests drive real git in temp repos; ~2s alone, but well past the 5s default when turbo runs every
    // package's suite at once on a busy machine.
    testTimeout: 20_000,
  },
});

import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here. The session-service tests drive whole sessions with real git
// checkpoints, which take longer than Vitest's 5 s default on the slower macOS CI runners.
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], setupFiles: ["./src/main/test-setup.ts"], testTimeout: 30_000 },
});

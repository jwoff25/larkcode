import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here.
export default defineConfig({ test: { include: ["src/**/*.test.ts"], setupFiles: ["./src/main/test-setup.ts"] } });

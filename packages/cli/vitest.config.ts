import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here.
export default defineConfig({ test: { setupFiles: ["./src/test-setup.ts"] } });

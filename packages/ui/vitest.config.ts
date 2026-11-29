import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here.
export default defineConfig({ test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"] } });

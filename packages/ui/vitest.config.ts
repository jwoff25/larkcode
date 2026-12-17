import { defineConfig } from "vitest/config";

// Vitest only discovers a default export here. It blanks CSS by default; styles.css is kept so a test can read its rules.
export default defineConfig({
  test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"], css: { include: [/styles\.css/] } },
});

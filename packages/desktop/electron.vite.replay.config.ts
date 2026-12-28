import { defineConfig } from "electron-vite";

// The chunk replay (`pnpm replay`), a development tool: built apart from the app, so it never ships with it.
// electron-vite only discovers a default export here.
export default defineConfig({
  main: {
    build: {
      outDir: "dist/replay",
      externalizeDeps: false,
      rolldownOptions: { input: { index: "src/replay/index.ts" } },
    },
  },
});

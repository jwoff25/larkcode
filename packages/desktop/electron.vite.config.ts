import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";
import { sourceAppOf } from "./src/build/dev-app-name.mjs";
import { contentSecurityPolicy } from "./src/main/window-security.js";

/** Adds the content security policy to index.html: strict in builds, relaxed only as far as Vite's dev server needs. */
function contentSecurityPolicyPlugin(): Plugin {
  let mode: "development" | "production" = "production";
  return {
    name: "larkcode-csp",
    configResolved(config) {
      mode = config.command === "serve" ? "development" : "production";
    },
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: contentSecurityPolicy(mode) },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

/** Has electron-vite start the LarkCode.app that dev-app-name.mjs made (macOS only), if it is there. */
function useSourceApp(): void {
  if (process.platform !== "darwin" || process.env.ELECTRON_EXEC_PATH) return;
  const electronDir = dirname(createRequire(import.meta.url).resolve("electron"));
  const binary = join(sourceAppOf(join(electronDir, "dist", "Electron.app")), "Contents", "MacOS", "Electron");
  if (existsSync(binary)) process.env.ELECTRON_EXEC_PATH = binary;
}

useSourceApp();

// Vitest and electron-vite only discover a default export here.
export default defineConfig({
  main: {
    // Bundle every dependency into the main process, so the packaged app ships no node_modules but node-pty
    // (electron-builder copies out/ and the package's production dependencies).
    build: {
      externalizeDeps: false,
      // The app's main process, and the `larkcode` CLI it carries (run in Node mode; see src/cli/index.ts).
      rolldownOptions: {
        input: { index: "src/main/index.ts", cli: "src/cli/index.ts" },
        // A native module can't be bundled; it is loaded from node_modules at run time (see src/main/pty-loader.ts).
        external: ["node-pty"],
      },
    },
  },
  preload: {
    build: {
      // A sandboxed preload can't be an ES module.
      rolldownOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } },
    },
  },
  renderer: {
    plugins: [contentSecurityPolicyPlugin()],
  },
});

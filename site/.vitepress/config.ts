import { defineConfig } from "vitepress";

// The documentation site. `pnpm --filter @stepwise/site dev` serves it with live reload; `build` writes dist/.
export default defineConfig({
  title: "LarkCode",
  description: "An AI coding harness that teaches: it plans everything, then delivers code about 50 lines at a time.",
  // GitHub Pages serves a project site under /<repository>/; the Pages workflow sets this.
  base: process.env.LARKCODE_SITE_BASE ?? "/",
  srcDir: "content",
  outDir: "dist",
  cleanUrls: true,
  lastUpdated: false,
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/getting-started" },
      { text: "Models", link: "/guide/models" },
      { text: "Contributing", link: "/contributing" },
    ],
    sidebar: [
      {
        text: "Start here",
        items: [
          { text: "Getting started", link: "/guide/getting-started" },
          { text: "How a session works", link: "/guide/how-it-works" },
        ],
      },
      {
        text: "Using LarkCode",
        items: [
          { text: "The desktop app", link: "/guide/desktop" },
          { text: "The command line", link: "/guide/cli" },
          { text: "Claude Code", link: "/guide/claude-code" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "Models and providers", link: "/guide/models" },
          { text: "Configuration", link: "/guide/configuration" },
          { text: "Security", link: "/security" },
        ],
      },
      { text: "Project", items: [{ text: "Contributing", link: "/contributing" }] },
    ],
    search: { provider: "local" },
    footer: { message: "Released under the Apache-2.0 license." },
  },
});

import { defineConfig } from "vitepress";

// Set LARKCODE_SITE_BASE when serving the built site under a sub-path (such as /larkcode/).
const base = process.env.LARKCODE_SITE_BASE ?? "/";

// The documentation site. `pnpm --filter @larkcode/site dev` serves it with live reload; `build` writes dist/.
export default defineConfig({
  title: "LarkCode",
  description: "An AI coding harness that teaches: it plans everything, then teaches you the code.",
  base,
  // head links aren't rewritten for base, unlike the logo and markdown links.
  head: [["link", { rel: "icon", type: "image/png", href: `${base}favicon.png` }]],
  srcDir: "content",
  outDir: "dist",
  cleanUrls: true,
  lastUpdated: false,
  themeConfig: {
    logo: { src: "/logo.png", alt: "" },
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
          { text: "GitHub", link: "/guide/github" },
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

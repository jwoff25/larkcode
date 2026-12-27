import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { collectDesignReferences, linksIn, loadReferenceImages } from "./design-references.js";
import { initHarness } from "./init.js";
import type { PageCapture, PageRenderer } from "./page-audit.js";
import { HarnessStore } from "./store.js";
import { PNG_BASE64, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const image = { mediaType: "image/png", data: PNG_BASE64 };

async function store(): Promise<HarnessStore> {
  const root = await tempDir();
  await initHarness(root);
  return new HarnessStore(root);
}

/** A renderer that captures every page as `PNG_BASE64`, and fails for URLs containing "down". */
function fakeRenderer(): PageRenderer & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    capture: async (url, { viewports }) => {
      urls.push(url);
      if (url.includes("down")) throw new Error("net::ERR_NAME_NOT_RESOLVED");
      return viewports.map(
        (viewport): PageCapture => ({
          viewport,
          screenshot: { mediaType: "image/png", data: Buffer.from(url).toString("base64") },
          audit: {
            width: 1280,
            scrollWidth: 1280,
            textLength: 10,
            mediaCount: 0,
            lowContrast: [],
            smallTargets: [],
            imagesWithoutAlt: 0,
            colors: { "#0f172a": 3 },
            fonts: { Geist: 2 },
            fontSizes: { "15": 1 },
            radii: { "12": 1 },
            spacings: { "24": 1 },
            texts: [],
          },
          consoleErrors: [],
        }),
      );
    },
  };
}

describe("linksIn", () => {
  it("finds each http(s) link once, without trailing punctuation", () => {
    expect(linksIn("Like https://linear.app, and (https://stripe.com/docs). Again: https://linear.app")).toEqual([
      "https://linear.app",
      "https://stripe.com/docs",
    ]);
  });
});

describe("collectDesignReferences", () => {
  it("saves attached pictures and screenshots of linked pages, with what was measured", async () => {
    const harness = await store();
    const renderer = fakeRenderer();

    const result = await collectDesignReferences({
      store: harness,
      existing: [],
      images: [image],
      text: "Make it feel like https://linear.app",
      renderPage: renderer,
    });

    expect(renderer.urls).toEqual(["https://linear.app"]);
    expect(result.references).toEqual([
      { file: expect.stringMatching(/^design\/ref-[0-9a-f]{16}\.png$/), mediaType: "image/png", source: "attachment" },
      {
        file: expect.stringMatching(/^design\/ref-[0-9a-f]{16}\.png$/),
        mediaType: "image/png",
        source: "https://linear.app",
        measured: expect.stringContaining("Fonts: Geist"),
      },
    ]);
    expect(result.screenshots).toHaveLength(1);
    expect(result.note).toContain("- a picture the user attached (attached to this message)");
    expect(result.note).toContain(
      "- a screenshot of https://linear.app, which measured:\n    Colours, most used first: #0f172a",
    );
    const saved = await readFile(harness.path(result.references[0]?.file ?? ""));
    expect(saved.toString("base64")).toBe(PNG_BASE64);
    expect(await loadReferenceImages(harness, result.references, 1)).toEqual([result.screenshots[0]]);
  });

  it("leaves out a page that can't be opened, and links without a renderer", async () => {
    const harness = await store();
    const down = await collectDesignReferences({
      store: harness,
      existing: [],
      images: [],
      text: "like https://down.example",
      renderPage: fakeRenderer(),
    });
    expect(down).toEqual({ references: [], screenshots: [], note: "" });
    const noRenderer = await collectDesignReferences({
      store: harness,
      existing: [],
      images: [],
      text: "like https://linear.app",
      renderPage: undefined,
    });
    expect(noRenderer.references).toEqual([]);
  });

  it("keeps the earlier references, each picture once, newest last", async () => {
    const harness = await store();
    const first = await collectDesignReferences({
      store: harness,
      existing: [],
      images: [image],
      text: "",
      renderPage: undefined,
    });
    const again = await collectDesignReferences({
      store: harness,
      existing: first.references,
      images: [image],
      text: "",
      renderPage: undefined,
    });
    expect(again.references).toEqual(first.references);
  });
});

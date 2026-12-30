import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { startSmallChange } from "./chat.js";
import { initHarness } from "./init.js";
import type { PageRenderer } from "./page-audit.js";
import { explanationReply, filesReply, logicReply, presentChunk, skippingExplore, textStyle } from "./test-fixtures.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const OLD = "<main>A small lamp</main>\n";
const NAVY = "<main>A small navy lamp</main>\n";
const LARGE = "<main>A large lamp</main>\n";

/** Asks for `request` in a project with `file`, whose chunker writes `versions` in turn and whose planner says `verdicts`. */
async function changed(
  request: string,
  { file = "index.html", versions, verdicts }: { file?: string; versions: string[]; verdicts: object[] },
) {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  await writeFile(join(root, file), OLD);
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "page");
  await initHarness(root);
  await startSmallChange(root, {
    request,
    change: { title: "Larger lamp", brief: request, files: [file], verify: "Open the page.", checks: null },
    estimatedLines: 2,
  });
  const chunker = scriptedProvider(versions.map((content) => JSON.stringify(filesReply({ [file]: content }))));
  const explanation = explanationReply(file, 1, false);
  const explainer = scriptedProvider([explanation, explanation]);
  const looks: string[] = [];
  const planner = scriptedProvider([]);
  planner.provider.generateText = async (asked) => {
    const isLook = asked.json?.name === "fix_review";
    if (isLook) looks.push(asked.messages[0]?.content ?? "");
    const text = isLook ? JSON.stringify(verdicts.shift()) : logicReply(asked, []);
    return { text, usage: {}, finishReason: "stop", warnings: [] };
  };
  // A picture is the page's own text.
  const renderPage: PageRenderer = {
    capture: async (url, { viewports }) => {
      const data = await readFile(fileURLToPath(url), "utf8");
      return viewports.map((viewport) => ({
        viewport,
        screenshot: { mediaType: "image/png", data },
        audit: {
          ...{ width: viewport.width, scrollWidth: viewport.width, textLength: 20, mediaCount: 0, imagesWithoutAlt: 0 },
          ...{ lowContrast: [], smallTargets: [], colors: {}, fonts: {}, fontSizes: {}, radii: {}, spacings: {} },
          texts: ["a", "b", "c", "d", "e"].map((text) => textStyle({ text })),
        },
        consoleErrors: [],
      }));
    },
  };
  const notes: string[] = [];
  await withActivity(
    (activity) => activity.isNote && notes.push(activity.message),
    () =>
      presentChunk(root, {
        providerFor: (role) =>
          role === "explainer"
            ? explainer.provider
            : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
        env: process.env,
        renderPage,
      }),
  );
  return { looks, chunker, notes: notes.join("\n"), written: await readFile(join(root, file), "utf8") };
}

const verdict = (fields: object) => ({ widths: [], verdict: "fixed", stillWrong: "", worse: [], ...fields });

describe("the look at the screen after a small change done in one chunk", () => {
  it("compares it with the page before, at the widths the user named, and has what is missing put right", async () => {
    const { looks, chunker, written } = await changed("Make the lamp larger, also on tablets.", {
      versions: [NAVY, LARGE],
      verdicts: [verdict({ verdict: "not_fixed", stillWrong: "It is only navy." }), verdict({})],
    });

    expect(written).toBe(LARGE);
    expect(looks).toHaveLength(2);
    expect(looks[0]).toContain("The change the user asked for:");
    expect(looks[0]).toContain("Make the lamp larger");
    for (const place of ["1. Before the change, at the desktop", "2. Before the change, at the tablet"]) {
      expect(looks[0]).toContain(place);
    }
    expect(looks[0]).toContain("6. After the change, at the mobile");
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("It is only navy.");
  });

  it("opens nothing for a change that is about no page", async () => {
    const { looks, chunker } = await changed("Use port 4000.", {
      ...{ file: "server.mjs", versions: ["export const port = 4000;\n"], verdicts: [] },
    });
    expect(looks).toEqual([]);
    expect(chunker.requests).toHaveLength(1);
  });
});

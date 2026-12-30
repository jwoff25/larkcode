import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { writeReviewedFix } from "./alternative.js";
import { CheckWorktree } from "./checks.js";
import { fixReviewer } from "./fix-review.js";
import { GitHelper } from "./git.js";
import type { PageRenderer } from "./page-audit.js";
import { textStyle } from "./test-fixtures.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const REQUEST = "The score is far too small.";
const NAVY = "The score is navy.";
const LARGE = "The score is large.";

const reply = (content: string, path = "index.html") =>
  JSON.stringify({ approach: "Larger.", title: "Score", intent: "The score.", files: [{ path, content }] });
const verdict = (fields: object) => ({ widths: [], verdict: "fixed", stillWrong: "", worse: [], ...fields });
const NOT_FIXED = verdict({ verdict: "not_fixed", stillWrong: "It is only navy. Set it at 40px." });
const PREVIEW = {
  preview: {
    files: [{ path: "larkcode-preview.html", content: "<p>throwaway</p>" }],
    states: [{ name: "final score", path: "larkcode-preview.html" }],
  },
};

/** Fixes a chunk that wrote `index.html` and `score.css`, with the planner's `verdicts` and `previews` in turn. */
async function fixed(
  replies: string[],
  { verdicts = [], previews = [], file = "index.html" }: { verdicts?: object[]; previews?: object[]; file?: string },
) {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  const baseSha = git(root, "rev-parse", "HEAD");
  const shownSha = await helper.commitFiles({
    base: baseSha,
    files: [
      { path: "index.html", content: "The score is small." },
      { path: file === "index.html" ? "score.css" : file, content: "small" },
    ],
    message: "the chunk",
  });
  const chunk: PlanChunk = {
    id: "001",
    title: "Score",
    intent: "The score.",
    files: [file],
    estLines: 2,
    dependsOn: [],
    verify: "Open the page.",
    status: "pending",
    attempts: [{ summary: "A page.", reason: REQUEST, kind: "fix", sha: shownSha }],
    boilerplate: false,
  };
  const asked: { name: string; content: string; images: number }[] = [];
  const planner = scriptedProvider([]);
  planner.provider.generateText = async (request) => {
    const name = request.json?.name ?? "";
    const message = request.messages[0];
    asked.push({ name, content: message?.content ?? "", images: message?.images?.length ?? 0 });
    const answer =
      name === "state_preview" ? previews.shift() : name === "fix_review" ? verdicts.shift() : { calls: [] };
    return { text: JSON.stringify(answer), usage: {}, finishReason: "stop", warnings: [] };
  };
  // A picture is what the opened page and the styles next to it say.
  const renderPage: PageRenderer = {
    capture: async (url, { viewports }) => {
      const read = (name: string) => readFile(fileURLToPath(new URL(name, `file://${new URL(url).pathname}`)), "utf8");
      const isPreview = url.includes("larkcode-preview");
      const text = isPreview ? await read("score.css") : await read("index.html");
      return viewports.map((viewport) => ({
        viewport,
        screenshot: { mediaType: "image/png", data: text },
        audit: {
          ...{ width: viewport.width, textLength: text.length, mediaCount: 0, imagesWithoutAlt: 0 },
          ...{ lowContrast: [], smallTargets: [], colors: {}, fonts: {}, fontSizes: {}, radii: {}, spacings: {} },
          scrollWidth: viewport.width + (text.includes("wide") ? 200 : 0),
          texts: ["a", "b", "c", "d", "e"].map((text) => textStyle({ text })),
        },
        consoleErrors: [],
      }));
    },
  };
  const worktree = new CheckWorktree(helper, { checks: undefined, env: { PATH: process.env.PATH ?? "" } });
  const chunker = scriptedProvider(replies);
  const notes: string[] = [];
  const review = fixReviewer(
    {
      ...{ reviewer: planner.provider, renderPage, git: helper, worktree, env: {}, startSha: baseSha, mocks: [] },
      ...{ spec: "# Scores", referenceImages: [], preview: undefined },
      design: { system: null, references: [], isContinued: false },
    },
    { request: REQUEST, chunk, shownSha },
  );
  try {
    const result = await withActivity(
      (activity) => activity.isNote && notes.push(activity.message),
      () =>
        writeReviewedFix(
          {
            ...{ chunker: chunker.provider, git: helper, worktree, baseSha, onProgress: () => {} },
            input: {
              ...{ spec: "# Scores", conventions: "", chunk, rejected: [], files: [], laterChunks: [] },
              budget: { targetMin: 1, targetMax: 90, boilerplateMax: 90 },
            },
          },
          review,
        ),
    );
    const contentOf = (path: string) => helper.showFile(result.appliedSha, path);
    return { result, contentOf, asked, chunker, notes: notes.join("\n"), attempts: chunk.attempts };
  } finally {
    await worktree.dispose();
  }
}

describe("the look at the screen after a fix", () => {
  it("compares it with what the user saw, and has the chunker go on when what they said is still there", async () => {
    const { contentOf, asked, chunker, result, attempts, notes } = await fixed([reply(NAVY), reply(LARGE)], {
      verdicts: [NOT_FIXED, verdict({})],
    });

    expect(await contentOf("index.html")).toBe(LARGE);
    expect(asked.map(({ name }) => name)).toEqual(["fix_review", "fix_review"]);
    expect(asked[0]?.content).toContain(`What the user said:\n${REQUEST}`);
    expect(asked[0]?.content).toContain("1. As the user saw it, at the desktop width");
    expect(asked[0]?.images).toBe(4);
    const second = chunker.requests[1]?.messages[0]?.content ?? "";
    expect(second).toContain(NAVY);
    expect(second).toContain("still wrong on the screen. It is only navy. Set it at 40px.");
    expect(result.planChunk.attempts).toEqual(attempts);
    expect(notes).not.toContain("Still open");
  });

  it("tells the user what a second try leaves wrong", async () => {
    const { contentOf, notes } = await fixed([reply(NAVY), reply(LARGE)], { verdicts: [NOT_FIXED, NOT_FIXED] });
    expect(await contentOf("index.html")).toBe(LARGE);
    expect(notes).toContain("Still open after the fix, so have a look at it yourself:");
  });

  it("keeps the first try when the second leaves more wrong", async () => {
    const worse = [{ problem: "The title is gone.", fix: "Bring it back." }];
    const { contentOf, notes } = await fixed([reply(NAVY), reply(LARGE)], {
      verdicts: [NOT_FIXED, { ...NOT_FIXED, worse }],
    });
    expect(await contentOf("index.html")).toBe(NAVY);
    expect(notes).toContain("was no better, so I kept the first");
  });

  it("measures what the fix broke, whatever the reviewer says", async () => {
    const { chunker } = await fixed([reply("The score is wide."), reply(LARGE)], {
      verdicts: [verdict({}), verdict({})],
    });
    expect(chunker.requests[1]?.messages[0]?.content).toContain("sideways");
  });

  it("shows the place on a page of its own when the first page is unchanged, in both versions", async () => {
    const { asked, contentOf } = await fixed([reply("small, navy", "score.css"), reply("large", "score.css")], {
      verdicts: [NOT_FIXED, verdict({})],
      previews: [PREVIEW],
    });
    expect(await contentOf("score.css")).toBe("large");
    // The page is written once and opened again for the second try.
    const names = asked.map(({ name }) => name).filter((name) => ["state_preview", "fix_review"].includes(name));
    expect(names).toEqual(["state_preview", "fix_review", "fix_review"]);
    expect(asked.find(({ name }) => name === "state_preview")?.content).toContain(REQUEST);
    expect(asked.at(-1)?.content).toContain("in the state “final score”");
    await expect(contentOf("larkcode-preview.html")).rejects.toThrow();
  });

  it("lets a fix through that no picture can show", async () => {
    const { asked, chunker } = await fixed([reply("saves the score", "score.css")], { previews: [{ preview: null }] });
    expect(asked.filter(({ name }) => name === "fix_review")).toEqual([]);
    expect(chunker.requests).toHaveLength(1);
  });

  it("opens nothing for a fix that is about no page", async () => {
    const { asked } = await fixed([reply("port = 3000", "server.mjs")], { file: "server.mjs" });
    expect(asked).toEqual([]);
  });
});

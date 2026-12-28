import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { GitHelper } from "./git.js";
import { textsForLater } from "./later-work.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const later = (...files: string[]) => [{ files } as PlanChunk];

/** A page whose shared styles and header a chunk changes, with an old form further down. */
async function restyledPage() {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  const filler = "<hr />\n".repeat(8);
  const page = (nav: string) => `<nav>\n${nav}\n</nav>\n${filler}<button>\n  Open a room\n</button>\n`;
  const commit = (base: string, nav: string, css: string) =>
    helper.commitFiles({
      base,
      files: [
        { path: "page.tsx", content: page(nav) },
        { path: "globals.css", content: `/* Open a room */ ${css}` },
        { path: "form.tsx", content: "<label>Your topic</label>\n" },
      ],
      message: "page",
    });
  const baseSha = await commit(git(root, "rev-parse", "HEAD"), "Old name", "a {}");
  return { helper, range: { baseSha, sha: await commit(baseSha, "New name", "b {}") } };
}

describe("textsForLater", () => {
  it("leaves the parts of the page that only a later chunk writes for that chunk", async () => {
    const { helper, range } = await restyledPage();
    const isForLater = await textsForLater(helper, range, later("page.tsx", "form.tsx", "globals.css", "new.tsx"));

    expect(isForLater("Open a room")).toBe(true);
    expect(isForLater("your  topic")).toBe(true);
    // The chunk wrote this one, though a later chunk changes the file again.
    expect(isForLater("New name")).toBe(false);
    // Real data, or anything else not in the code: nobody's in particular.
    expect(isForLater("Ada")).toBe(false);
  });

  it("leaves nothing when no later chunk writes markup", async () => {
    const { helper, range } = await restyledPage();
    for (const chunks of [[], later("globals.css")]) {
      expect((await textsForLater(helper, range, chunks))("Open a room")).toBe(false);
    }
  });
});

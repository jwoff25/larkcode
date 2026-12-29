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

  it("leaves what a later chunk's files import for it too, by a relative path or an alias", async () => {
    const { helper, range } = await restyledPage();
    const files = [
      {
        path: "src/list.tsx",
        content: 'import { A } from "./data/a.js";\nimport { B } from "@/lib/b";\nimport "c";\n',
      },
      { path: "src/data/a.ts", content: 'export const A = "Ban homework";\n' },
      { path: "src/lib/b/index.ts", content: 'export const B = "Tax social media";\n' },
      { path: "src/c.ts", content: 'export const C = "Not imported";\n' },
    ];
    const baseSha = await helper.commitFiles({ base: range.baseSha, files, message: "list" });
    const change = [{ path: "page.tsx", content: "<p>Mine</p>\n" }];
    const sha = await helper.commitFiles({ base: baseSha, files: change, message: "page" });
    const isForLater = await textsForLater(helper, { baseSha, sha }, later("src/list.tsx"));

    expect(["Ban homework", "Tax social media", "Not imported", "Mine"].map(isForLater)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("leaves nothing when no later chunk writes markup", async () => {
    const { helper, range } = await restyledPage();
    for (const chunks of [[], later("globals.css")]) {
      expect((await textsForLater(helper, range, chunks))("Open a room")).toBe(false);
    }
  });
});

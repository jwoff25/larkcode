import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { PlanChunk } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { withActivity } from "./activity.js";
import { CheckWorktree } from "./checks.js";
import { GitHelper } from "./git.js";
import {
  drawEarlierPictures,
  type PictureReviewContext,
  pictureFixReviewer,
  reviewChunkPictures,
} from "./picture-review.js";
import { ReviewLimit } from "./review-limit.js";
import { HARNESS_FILES } from "./store.js";
import {
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  outlined,
  presentChunk,
  skippingExplore,
} from "./test-fixtures.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const PICTURES = [process.execPath, "pictures.mjs"];

/** Draws each line `name=look` of `screens.txt` as a 64 by 32 PNG whose last bytes are the look; fails without lines. */
const PICTURES_SCRIPT = `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const lines = readFileSync("screens.txt", "utf8").split("\\n").filter(Boolean);
if (lines[0] === "broken") throw new Error("no font");
const head = Buffer.from("89504e470d0a1a0a0000000d494844520000004000000020", "hex");
for (const line of lines) {
  const [name, look] = line.split("=");
  writeFileSync(join(process.env.LARKCODE_PICTURES, name + ".png"), Buffer.concat([head, Buffer.from(look)]));
}
`;

const verdict = (...problems: { problem: string; severity: "major" | "minor" }[]) =>
  JSON.stringify({ summary: "Looked.", problems: problems.map((p) => ({ where: "the title", fix: "Fix it.", ...p })) });
const STRETCHED = { problem: "The letters are stretched.", severity: "major" } as const;
const TIGHT = { problem: "Slightly tight.", severity: "minor" } as const;

const looksIn = (images: readonly { data: string }[] | undefined) =>
  images?.map(({ data }) => Buffer.from(data, "base64").subarray(24).toString("utf8"));

const CHUNK: PlanChunk = {
  id: "001",
  title: "Title screen",
  intent: "Draw the title.",
  files: ["screens.txt"],
  estLines: 2,
  dependsOn: [],
  verify: "Run it.",
  status: "pending",
  attempts: [],
  boilerplate: false,
};

/** A repository whose commits hold each of `versions` of `screens.txt`, and what a review of them needs. */
async function drawnProject(versions: string[], replies: string[]) {
  const root = await makeRepoWithCommit(await tempDir());
  const helper = new GitHelper(root);
  let base = git(root, "rev-parse", "HEAD");
  const shas: string[] = [];
  for (const content of versions) {
    const files = [
      { path: "screens.txt", content },
      { path: "pictures.mjs", content: PICTURES_SCRIPT },
    ];
    base = await helper.commitFiles({ base, files, message: "version" });
    shas.push(base);
  }
  const planner = scriptedProvider(replies);
  const worktree = new CheckWorktree(helper, { checks: undefined, env: { PATH: process.env.PATH ?? "" } });
  const context: PictureReviewContext = {
    ...{ reviewer: planner.provider, git: helper, worktree, env: {}, startSha: base, mocks: [], renderPage: undefined },
    ...{ spec: "# A game", referenceImages: [], preview: undefined, pictures: PICTURES, depth: "thorough" },
    design: { system: null, references: [], isContinued: false },
  };
  const notes: string[] = [];
  const noting = async <T>(work: () => Promise<T>) => {
    try {
      return await withActivity((activity) => activity.isNote && notes.push(activity.message), work);
    } finally {
      await worktree.dispose();
    }
  };
  const reviewed = (before: string, sha: string) => ({
    ...{ sha, files: [], chunk: CHUNK, laterChunks: [] },
    before: { sha: before, hasWebUi: false, startSha: undefined, colors: [] },
  });
  return { shas: shas as [string, string, string], planner, context, notes, noting, reviewed, root };
}

describe("the review of the pictures a program draws of its screens", () => {
  it("shows the reviewer the screens that changed, before and after, and looks again after the fixes", async () => {
    const { shas, planner, context, noting, reviewed } = await drawnProject(
      ["map=grass\ntitle=old\n", "map=grass\npause=grey\ntitle=stretched\n", "map=grass\npause=grey\ntitle=good\n"],
      [
        JSON.stringify({ widths: [], ...JSON.parse(verdict(STRETCHED, TIGHT)) }),
        JSON.stringify({ widths: [], ...JSON.parse(verdict(TIGHT)) }),
      ],
    );

    const { issues, left } = await noting(async () => {
      const review = await reviewChunkPictures(context, reviewed(shas[0], shas[1]));
      return { issues: review.issues, left: await review.remaining(shas[2]) };
    });

    expect(issues).toEqual([
      "Design review, the title: The letters are stretched. Fix: Fix it.",
      "Design review, the title: Slightly tight. Fix: Fix it.",
    ]);
    // The second look is only about what is seriously wrong.
    expect(left).toEqual([]);
    const [first, second] = planner.requests.map((request) => request.messages[0]);
    expect(looksIn(first?.images)).toEqual(["grey", "stretched", "old"]);
    expect(first?.content).toContain("2. the screen “title” (64x32px), as the program draws it");
    expect(first?.content).toContain("3. The same screen before this chunk: the screen “title”");
    expect(looksIn(second?.images)).toEqual(["grey", "good", "old"]);
    expect(second?.content).toContain("This is your second look.");
  });

  it("asks no model when the chunk changes nothing on the screen", async () => {
    const { shas, planner, context, noting, reviewed } = await drawnProject(["title=a\n", "title=a\n\n"], []);
    expect((await noting(() => reviewChunkPictures(context, reviewed(shas[0], shas[1])))).issues).toEqual([]);
    expect(planner.requests).toEqual([]);
  });

  it("tells the user why there are no pictures, and lets the chunk through", async () => {
    const { shas, planner, context, noting, notes, reviewed } = await drawnProject(["title=a\n", "broken\n"], []);
    expect((await noting(() => reviewChunkPictures(context, reviewed(shas[0], shas[1])))).issues).toEqual([]);
    expect(planner.requests).toEqual([]);
    expect(notes.join("\n")).toContain("I have no pictures of the program's screens");
    expect(notes.join("\n")).toContain("no font");
  });

  it("looks at a program's first pictures, and at most four of them", async () => {
    const screens = ["a", "b", "c", "d", "e"].map((name) => `${name}=${name}\n`).join("");
    const { shas, planner, context, noting, notes, reviewed } = await drawnProject(
      ["broken\n", screens],
      [verdict(STRETCHED)],
    );
    const standard = { ...context, depth: "standard" } as const;
    const { issues } = await noting(() => reviewChunkPictures(standard, reviewed(shas[0], shas[1])));
    expect(issues).toHaveLength(1);
    expect(looksIn(planner.requests[0]?.messages[0]?.images)).toEqual(["a", "b", "c", "d"]);
    expect(notes.join("\n")).toContain("not at e.");
  });

  it("looks at each screen that changed before its variants", async () => {
    const variants = ["Editor a", "Editor b", "Library a", "Library b", "Reader a", "Reader b"];
    const names = ["Editor", "Library", "Reader", "Settings", ...variants];
    const screens = (look: string) => names.map((name) => `${name}=${look} ${name}\n`).join("");
    const { shas, planner, context, noting, notes, reviewed } = await drawnProject(
      [screens("old"), screens("new")],
      [verdict()],
    );
    const standard = { ...context, depth: "standard" } as const;
    await noting(() => reviewChunkPictures(standard, reviewed(shas[0], shas[1])));
    expect(looksIn(planner.requests[0]?.messages[0]?.images)?.slice(0, 4)).toEqual([
      "new Editor",
      "new Library",
      "new Reader",
      "new Settings",
    ]);
    expect(notes.join("\n")).toContain("not at Editor a, Editor b, Library a, Library b, Reader a and 1 more.");
  });

  it("uses the pictures drawn ahead instead of drawing them again, and none where the command fails", async () => {
    const { shas, planner, context, noting, reviewed, root } = await drawnProject(
      ["title=old\n", "broken\n", "title=new\n"],
      [verdict()],
    );
    await noting(async () => {
      expect(await drawEarlierPictures(context, shas[1])).toEqual([]);
      const earlierPictures = Promise.resolve(await drawEarlierPictures(context, shas[0]));
      expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
      // The version before the chunk can't draw anything, so what the reviewer sees of it was drawn ahead.
      await reviewChunkPictures({ ...context, depth: "standard", earlierPictures }, { ...reviewed(shas[1], shas[2]) });
    });
    expect(looksIn(planner.requests[0]?.messages[0]?.images)).toEqual(["new", "old"]);
  });

  it("compares a fix the user asked for with what they saw", async () => {
    const answer = {
      ...{ widths: [], verdict: "not_fixed", stillWrong: "It is only navy." },
      worse: [{ problem: "The hint is gone.", fix: "Bring it back." }],
    };
    const { shas, planner, context, noting, notes } = await drawnProject(
      ["title=small\n", "title=navy\n", "title=small\n\n"],
      [JSON.stringify(answer)],
    );
    const review = pictureFixReviewer(context, { request: "Too small.", chunk: CHUNK, shownSha: shas[0] });
    await noting(async () => {
      expect(await review(shas[1], [])).toEqual([
        "What the user said is still wrong on the screen. It is only navy.",
        "The fix made this worse: The hint is gone. Fix: Bring it back.",
      ]);
      expect(await review(shas[2], [])).toEqual([]);
    });
    expect(looksIn(planner.requests[0]?.messages[0]?.images)).toEqual(["small", "navy"]);
    expect(planner.requests).toHaveLength(1);
    expect(notes.join("\n")).toContain("The fix alters none of the pictures");
  });

  it("stops drawing when the time for looking is up", async () => {
    const { shas, context, noting } = await drawnProject(["title=a\n", "title=b\n"], []);
    const slow = { ...context, pictures: [process.execPath, "-e", "setTimeout(() => {}, 60_000)"] };
    const review = pictureFixReviewer(slow, { request: "Bigger.", chunk: CHUNK, shownSha: shas[0] });
    const limit = new ReviewLimit({ designLookMs: 1_000, designMs: 50_000, totalMs: 50_000 });
    limit.start();
    const started = Date.now();
    expect(await noting(() => limit.firstLook((stop) => review(shas[1], [], stop)))).toBeUndefined();
    limit.stop();
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it("sends what it finds in a written chunk back to the chunker, for files of any kind", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "pictures.mjs"), PICTURES_SCRIPT);
    const { root, store } = await justInTimeProject(dir, {
      design: LLD_DESIGN,
      chunks: [outlined("001", ["screens.txt"], [item("title", "screens.txt")])],
    });
    const spec = await store.readText(HARNESS_FILES.spec);
    await store.writeText(
      HARNESS_FILES.spec,
      spec.replace("## Architecture", "## Design direction\n\nCrisp pixels.\n\n## Architecture"),
    );
    const config = await store.readConfig();
    await store.writeConfig({
      ...config,
      checks: { ...config.checks, pictures: PICTURES },
      chunks: { loop: true, review: false, lean: false },
    });
    const chunker = scriptedProvider(
      ["title=stretched\n", "title=good\n"].map((text) => JSON.stringify(filesReply({ "screens.txt": text }))),
    );
    const planner = scriptedProvider([verdict(STRETCHED)]);
    const explainer = scriptedProvider([explanationReply("screens.txt", 1, false)]);

    await presentChunk(root, {
      providerFor: (role) =>
        role === "explainer"
          ? explainer.provider
          : skippingExplore(role === "planner" ? planner.provider : chunker.provider),
      env: process.env,
    });

    expect(await readFile(join(root, "screens.txt"), "utf8")).toBe("title=good\n");
    expect(planner.requests[0]?.messages[0]?.content).toContain("Crisp pixels.");
    expect(chunker.requests[0]?.messages[0]?.content).toContain("LARKCODE_PICTURES");
    expect(chunker.requests[0]?.messages[0]?.content).toContain("with input going on");
    expect(chunker.requests[1]?.messages.at(-1)?.content).toContain("The letters are stretched.");
  });
});

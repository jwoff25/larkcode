import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatAttachment } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { saveChatAttachments } from "./attachments.js";
import { assetFileName, userEditsPathspec } from "./chat-assets.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { nextChunk } from "./delivery.js";
import { GitHelper } from "./git.js";
import { approve } from "./session.js";
import { HarnessStore } from "./store.js";
import {
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  presentChunk,
  reconcileModels,
  SUM_V1,
  styleReply,
} from "./test-fixtures.js";
import { git, PNG_BASE64, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const base64 = (text: string) => Buffer.from(text).toString("base64");
const LOGO = { name: "logo.png", data: PNG_BASE64 };

const image = (name: string): ChatAttachment => ({
  kind: "image",
  id: `${"a".repeat(64)}.png`,
  name,
  mediaType: "image/png",
  bytes: 1,
});
const text = (name: string): ChatAttachment => ({ kind: "text", id: `${"a".repeat(64)}.txt`, name, bytes: 1 });

describe("assetFileName", () => {
  it.each([
    ["Screenshot 2026-12-24 at 3.51.02\u202fPM.png", "Screenshot-2026-12-24-at-3.51.02-PM.png"],
    ["LOGO.PNG", "LOGO.PNG"],
    ["really-a-png.jpg", "really-a-png.png"],
    ["pasted", "pasted.png"],
    ["..hidden.png", "hidden.png"],
    ['a<b>:"c|?*`.png', "abc.png"],
    ["con.png", "file-con.png"],
    ["日本語.png", "日本語.png"],
    ["***", "file.png"],
    [`${"x".repeat(200)}.png`, `${"x".repeat(80)}.png`],
  ])("names the image %j %j", (name, expected) => {
    expect(assetFileName(image(name))).toBe(expected);
  });

  it.each([
    ["icon.svg", "icon.svg"],
    ["prices.csv", "prices.csv"],
    ["app.test.ts", "app.test.ts.txt"],
    [".gitignore", "gitignore.txt"],
    ["CLAUDE.md", "CLAUDE.md.txt"],
    ["package.json", "package.json.txt"],
    ["LICENSE", "LICENSE.txt"],
  ])("names the text file %j %j, so tools don't act on it", (name, expected) => {
    expect(assetFileName(text(name))).toBe(expected);
  });
});

describe("saveChatAssets", () => {
  it("never overwrites a file, numbering the new one, and reuses one with the same contents", async () => {
    const root = await tempDir();
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "logo.png"), "the user's own");

    const [first] = await saveChatAttachments(root, [LOGO]);
    const [again] = await saveChatAttachments(root, [LOGO]);

    expect([first?.path, again?.path]).toEqual(["assets/logo-2.png", "assets/logo-2.png"]);
    expect(await readFile(join(root, "assets", "logo.png"), "utf8")).toBe("the user's own");
    expect((await new HarnessStore(root).readChatAssets()).files.map((f) => f.path)).toEqual(["assets/logo-2.png"]);
  });

  it.skipIf(process.platform === "win32")("refuses an assets folder that links elsewhere", async () => {
    const [root, outside] = await Promise.all([tempDir(), tempDir()]);
    await symlink(outside, join(root, "assets"));

    await expect(saveChatAttachments(root, [LOGO])).rejects.toThrow("assets is a symbolic link");
  });
});

describe("files attached while a chunk is under review", () => {
  it("aren't an edit to the chunk, are committed with it, and leave the next chunk on plan", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await saveChatAttachments(root, [LOGO, { name: "copy [1].md", data: base64("Hello") }]);

    const result = await approve(root);

    expect(result).toMatchObject({ approved: "chunk", hasEdits: false });
    expect(git(root, "show", "--format=", "--name-only", "HEAD").split("\n").sort()).toEqual([
      "assets/copy-[1].md",
      "assets/logo.png",
      "src/sum.mjs",
    ]);
    const next = await nextChunk(root, { ...deliveryModels(EXPLANATIONS.slice(1)), env });
    expect(next).toMatchObject({ chunk: { source: "answer-key" } });
  });

  it("don't hide the user's real edits, which are reviewed alone", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await saveChatAttachments(root, [LOGO]);
    await writeFile(join(root, "src", "sum.mjs"), `// Adds two numbers.\n${SUM_V1}`);
    const { reconcile } = reconcileModels([styleReply(["h1"], "Start each module with a comment.")]);

    await approve(root, { reconcile });

    expect((await store.readReview("001")).hunks.map((h) => h.file)).toEqual(["src/sum.mjs"]);
  });

  it("count as edits again once the user changes them", async () => {
    const root = await tempDir();
    await new GitHelper(root).init();
    await saveChatAttachments(root, [LOGO, { name: "copy.md", data: base64("Hello") }]);
    await writeFile(join(root, "assets", "copy.md"), "Hello there");

    expect(await userEditsPathspec(root)).toEqual([...PROJECT_PATHSPEC, ":(exclude,literal)assets/logo.png"]);
  });
});

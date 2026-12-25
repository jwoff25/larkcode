import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ChatAttachment, chatFileStandIn } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { saveChatAttachments } from "./attachments.js";
import { isBinaryContent } from "./binary-content.js";
import {
  chatFileName,
  chatFilesDir,
  listChatFiles,
  missingChatFileIssues,
  olderChatFilesDir,
  readChatFile,
} from "./chat-files.js";
import { applyChunk, unapplyChunk } from "./chunk-files.js";
import { GitHelper } from "./git.js";
import { approve } from "./session.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk } from "./test-fixtures.js";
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

describe("chatFileName", () => {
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
    expect(chatFileName(image(name))).toBe(expected);
  });

  it.each([
    ["icon.svg", "icon.svg"],
    ["prices.csv", "prices.csv"],
    ["app.test.ts", "app.test.ts"],
    [".gitignore", "gitignore"],
    ["LICENSE", "LICENSE"],
  ])("names the text file %j %j", (name, expected) => {
    expect(chatFileName(text(name))).toBe(expected);
  });
});

describe("chat files", () => {
  it("are kept outside the project, never overwritten, and reused when sent again", async () => {
    const root = await tempDir();
    const [first] = await saveChatAttachments(root, [LOGO]);
    const [again] = await saveChatAttachments(root, [LOGO]);
    const [other] = await saveChatAttachments(root, [{ name: "logo.png", data: base64("a different logo") }]);

    expect([first?.file, again?.file]).toEqual(["logo.png", "logo.png"]);
    expect(other?.file).toBe("logo-2.png");
    expect(await listChatFiles(root)).toEqual(["logo-2.png", "logo.png"]);
    expect(await readdir(root)).toEqual([]);
    expect(await readFile(join(chatFilesDir(root), "logo.png"))).toEqual(Buffer.from(PNG_BASE64, "base64"));
  });

  it("come into the project byte for byte when a chunk names one, and go again with the chunk", async () => {
    const root = await tempDir();
    const helper = new GitHelper(root);
    await helper.init();
    await writeFile(join(root, "README.md"), "hi\n");
    const base = (await helper.checkpoint("base", "base")).sha;
    await saveChatAttachments(root, [LOGO]);

    const sha = await helper.commitFiles({
      base,
      files: [{ path: "public/logo.png", content: chatFileStandIn("logo.png") }],
      message: "chunk",
    });
    const chunk = { id: "001", baseSha: base, appliedSha: sha, changes: [{ file: "public/logo.png" }] };
    expect(await applyChunk(root, helper, chunk)).toBeUndefined();

    const bytes = Buffer.from(PNG_BASE64, "base64");
    expect(await readFile(join(root, "public", "logo.png"))).toEqual(bytes);
    // Read as text it is a stand-in, and committing that again keeps the picture whole.
    const shown = await helper.showFile(sha, "public/logo.png");
    expect(isBinaryContent(shown)).toBe(true);
    const again = await helper.commitFiles({ base, files: [{ path: "logo2.png", content: shown }], message: "again" });
    expect(await helper.readFileBytes(again, "logo2.png")).toEqual(bytes);

    await unapplyChunk(root, helper, chunk, "refuse");
    await expect(readFile(join(root, "public", "logo.png"))).rejects.toThrow("ENOENT");
  });

  it("that were never sent are named to the model, and never written", async () => {
    const root = await tempDir();
    const helper = new GitHelper(root);
    await helper.init();
    const base = (await helper.checkpoint("base", "base")).sha;
    await saveChatAttachments(root, [LOGO]);
    const files = [{ path: "public/hero.png", content: chatFileStandIn("hero.png") }];

    expect(await missingChatFileIssues(root, files)).toEqual([
      "public/hero.png stands for hero.png, which isn't a file the user sent. The files they sent are logo.png.",
    ]);
    await expect(helper.commitFiles({ base, files, message: "chunk" })).rejects.toThrow("there is no such file");
  });

  it("sent while a chunk is under review aren't an edit to it", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    await saveChatAttachments(root, [LOGO]);

    expect(await approve(root)).toMatchObject({ approved: "chunk", hasEdits: false });
    expect(git(root, "show", "--format=", "--name-only", "HEAD")).toBe("src/sum.mjs");
  });
});

describe("pictures from older versions", () => {
  it("are listed and can be used like the newer ones, but the secrets kept beside them can't", async () => {
    const root = await tempDir();
    const older = olderChatFilesDir(root);
    await mkdir(older, { recursive: true });
    await writeFile(join(older, "3892f0f3.png"), Buffer.from(PNG_BASE64, "base64"));
    await writeFile(join(older, "5f063db1.txt"), "API_KEY=sk-1\n");
    await saveChatAttachments(root, [LOGO]);

    expect(await listChatFiles(root)).toEqual(["logo.png", "3892f0f3.png"]);
    expect((await readChatFile(root, "3892f0f3.png"))?.toString("base64")).toBe(PNG_BASE64);
    expect(await readChatFile(root, "5f063db1.txt")).toBeUndefined();
  });
});

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_CHAT_ATTACHMENTS, MAX_IMAGE_ATTACHMENT_BYTES, MAX_TEXT_ATTACHMENT_BYTES } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  ATTACHMENTS_DIR,
  attachmentNote,
  loadChatAttachments,
  NO_ATTACHMENTS,
  readChatImage,
  saveChatAttachments,
  withAttachments,
} from "./attachments.js";
import { LarkCodeError } from "./errors.js";
import { HarnessStore } from "./store.js";
import { PNG_BASE64, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const base64 = (text: string) => Buffer.from(text).toString("base64");
/** A PNG of `size` bytes: the PNG signature, then padding. */
const pngOfSize = (size: number) => {
  const bytes = Buffer.alloc(size);
  Buffer.from(PNG_BASE64, "base64").copy(bytes);
  return bytes.toString("base64");
};

describe("saveChatAttachments", () => {
  it("saves images and text files under their hash, in the order given, once each", async () => {
    const root = await tempDir();

    const saved = await saveChatAttachments(root, [
      { name: "shots/screen.png", data: PNG_BASE64 },
      { name: "C:\\logs\\error.log", data: base64("boom\n") },
      { name: "again.png", data: PNG_BASE64 },
    ]);

    expect(saved).toEqual([
      {
        kind: "image",
        id: expect.stringMatching(/^[0-9a-f]{64}\.png$/),
        name: "screen.png",
        mediaType: "image/png",
        bytes: 70,
      },
      { kind: "text", id: expect.stringMatching(/^[0-9a-f]{64}\.txt$/), name: "error.log", bytes: 5 },
      expect.objectContaining({ name: "again.png", id: saved[0]?.id }),
    ]);
    const dir = new HarnessStore(root).path(ATTACHMENTS_DIR);
    expect((await readdir(dir)).sort()).toEqual([saved[0]?.id, saved[1]?.id].sort());
    expect(await readFile(join(dir, saved[1]?.id ?? ""), "utf8")).toBe("boom\n");
  });

  it("keeps attachments an earlier message saved as they are", async () => {
    const root = await tempDir();
    const [earlier] = await saveChatAttachments(root, [{ name: "a.txt", data: base64("a") }]);

    const saved = await saveChatAttachments(root, [
      earlier ?? { name: "x", data: "" },
      { name: "b.txt", data: base64("b") },
    ]);

    expect(saved[0]).toBe(earlier);
    expect(saved[1]).toMatchObject({ name: "b.txt", kind: "text" });
  });

  it("refuses a file that is neither an image nor text, naming it", async () => {
    const root = await tempDir();
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe]).toString("base64");

    await expect(saveChatAttachments(root, [{ name: "spec.pdf", data: pdf }])).rejects.toThrow(
      "Can't attach `spec.pdf`: LarkCode can attach images (PNG, JPEG, GIF or WebP) and text files, and this is neither.",
    );
  });

  it("refuses files over the size limits and too many files, before saving any", async () => {
    const root = await tempDir();
    const bigImage = { name: "big.png", data: pngOfSize(MAX_IMAGE_ATTACHMENT_BYTES + 1) };
    const bigText = { name: "big.txt", data: base64("x".repeat(MAX_TEXT_ATTACHMENT_BYTES + 1)) };
    const halfText = (name: string) => ({ name, data: base64("x".repeat(MAX_TEXT_ATTACHMENT_BYTES)) });
    const small = { name: "a.txt", data: base64("a") };

    await expect(saveChatAttachments(root, [bigImage])).rejects.toThrow(/`big.png`: it is 5 MB.*at most 5 MB/);
    await expect(saveChatAttachments(root, [bigText])).rejects.toThrow(/`big.txt`.*at most 256 KB/);
    await expect(saveChatAttachments(root, [halfText("1.txt"), halfText("2.txt"), halfText("3.txt")])).rejects.toThrow(
      /add up to 768 KB; the limit is 512 KB/,
    );
    await expect(saveChatAttachments(root, Array(MAX_CHAT_ATTACHMENTS + 1).fill(small))).rejects.toThrow(LarkCodeError);
    expect(await new HarnessStore(root).exists()).toBe(false);
  });
});

describe("loadChatAttachments", () => {
  it("reads images back as base64 and text files as text", async () => {
    const root = await tempDir();
    const saved = await saveChatAttachments(root, [
      { name: "notes.md", data: base64("# Notes\n") },
      { name: "screen.png", data: PNG_BASE64 },
    ]);

    const loaded = await loadChatAttachments(root, saved);

    expect(loaded).toEqual({
      attachments: saved,
      images: [{ mediaType: "image/png", data: PNG_BASE64 }],
      texts: [{ name: "notes.md", text: "# Notes\n" }],
    });
    const [, image] = saved;
    if (!image) throw new Error("expected two attachments");
    expect(await readChatImage(root, image)).toEqual({ mediaType: "image/png", data: PNG_BASE64 });
  });

  it("says to attach a file again when it is missing or was changed", async () => {
    const root = await tempDir();
    const [saved] = await saveChatAttachments(root, [{ name: "notes.md", data: base64("a") }]);
    if (!saved) throw new Error("expected an attachment");
    const path = new HarnessStore(root).path(join(ATTACHMENTS_DIR, saved.id));

    await writeFile(path, "changed");
    await expect(loadChatAttachments(root, [saved])).rejects.toThrow(/`notes.md`.*was changed.*Attach it again/);
    await writeFile(path, "a");
    await expect(readChatImage(root, saved)).rejects.toThrow("`notes.md` is not an image.");
  });

  it("needs no files for no attachments", async () => {
    expect(await loadChatAttachments(await tempDir(), [])).toBe(NO_ATTACHMENTS);
  });
});

describe("withAttachments", () => {
  it("names the images and quotes each text file in a fence longer than any inside it", () => {
    const text = withAttachments("Fix this", {
      attachments: [
        { kind: "image", id: `${"a".repeat(64)}.png`, name: "bug.png", mediaType: "image/png", bytes: 1 },
        { kind: "text", id: `${"b".repeat(64)}.txt`, name: "README.md", bytes: 1 },
      ],
      images: [{ mediaType: "image/png", data: PNG_BASE64 }],
      texts: [{ name: "README.md", text: "Run:\n````sh\nnpm test\n````\n" }],
    });

    expect(text).toBe(
      "Fix this\n\nThe user attached an image: `bug.png`. Later steps only read what you write, never the images, " +
        "so say what in them matters wherever you rely on it.\n\n" +
        "The user attached the file `README.md`:\n`````\nRun:\n````sh\nnpm test\n````\n`````",
    );
  });

  it("leaves a message without attachments as it is", () => {
    expect(withAttachments("Hello", NO_ATTACHMENTS)).toBe("Hello");
    expect(attachmentNote(undefined)).toBe("");
  });
});

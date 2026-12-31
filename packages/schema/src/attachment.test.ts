import { describe, expect, it } from "vitest";
import {
  chatFileNamed,
  chatFileStandIn,
  formatBytes,
  oversizedAttachmentMessage,
  sniffAttachment,
} from "./attachment.js";
import { ChatTriggerSchema } from "./chat.js";

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new TextEncoder().encode(text);

describe("sniffAttachment", () => {
  it("knows the image types the models read by their first bytes", () => {
    expect(sniffAttachment(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toEqual({
      kind: "image",
      mediaType: "image/png",
    });
    expect(sniffAttachment(bytes(0xff, 0xd8, 0xff, 0xe0))).toEqual({ kind: "image", mediaType: "image/jpeg" });
    expect(sniffAttachment(ascii("GIF89a..."))).toEqual({ kind: "image", mediaType: "image/gif" });
    expect(sniffAttachment(ascii("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ kind: "image", mediaType: "image/webp" });
  });

  it("takes UTF-8 without NUL characters as text, and anything else as unsupported", () => {
    expect(sniffAttachment(ascii("const π = 3.14;\n"))).toEqual({ kind: "text", text: "const π = 3.14;\n" });
    expect(sniffAttachment(bytes(0xef, 0xbb, 0xbf, 0x61))).toEqual({ kind: "text", text: "a" });
    expect(sniffAttachment(new Uint8Array())).toEqual({ kind: "text", text: "" });
    expect(sniffAttachment(bytes(0x25, 0x50, 0x44, 0x46, 0x00))).toEqual({ kind: "unsupported" });
    expect(sniffAttachment(bytes(0xc3, 0x28))).toEqual({ kind: "unsupported" });
  });
});

describe("attachment messages", () => {
  it("formats sizes and says the limit for the file's kind", () => {
    expect([
      formatBytes(512),
      formatBytes(2048),
      formatBytes(5 * 1024 * 1024),
      formatBytes(1.25 * 1024 * 1024),
    ]).toEqual(["512 bytes", "2 KB", "5 MB", "1.3 MB"]);
    expect(oversizedAttachmentMessage("a.png", "image", 6 * 1024 * 1024)).toBe(
      "Can't attach `a.png`: it is 6 MB, and images can be at most 5 MB.",
    );
  });
});

describe("ChatTriggerSchema", () => {
  it("keeps a message's attachments, and older messages without any still parse", () => {
    const attachment = { kind: "text", id: `${"0".repeat(64)}.txt`, name: "a.md", bytes: 3 };

    expect(ChatTriggerSchema.parse({ type: "message", text: "hi", mode: "code", attachments: [attachment] })).toEqual({
      type: "message",
      text: "hi",
      mode: "code",
      attachments: [attachment],
    });
    expect(ChatTriggerSchema.safeParse({ type: "message", text: "hi", mode: "code" }).success).toBe(true);
    expect(
      ChatTriggerSchema.safeParse({
        type: "message",
        text: "hi",
        mode: "code",
        attachments: [{ ...attachment, id: "../../etc/passwd" }],
      }).success,
    ).toBe(false);
  });
});

describe("chatFileNamed", () => {
  it("reads a stand-in, also one a model quoted or ended with a colon", () => {
    for (const content of [
      chatFileStandIn("my logo.png"),
      "`larkcode-file:my logo.png`\n",
      "larkcode-file:my logo.png:",
    ]) {
      expect(chatFileNamed(content)).toBe("my logo.png");
    }
    expect(chatFileNamed("see larkcode-file:logo.png")).toBeUndefined();
    expect(chatFileNamed("larkcode-file:../logo.png")).toBeUndefined();
  });
});

import { t } from "@larkcode/i18n";
import { z } from "zod";

/** Most files one chat message can carry. */
export const MAX_CHAT_ATTACHMENTS = 10;
/** Largest image a chat message can carry, in bytes (the smallest limit among the model APIs, Anthropic's 5 MB). */
export const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Largest text file a chat message can carry, in bytes. Its text goes into the prompt, so it must stay small. */
export const MAX_TEXT_ATTACHMENT_BYTES = 256 * 1024;
/** Most text, in bytes, all of one message's text files may add to the prompt. */
export const MAX_TEXT_ATTACHMENTS_TOTAL_BYTES = 512 * 1024;

/** The image types the models can read. Anything else is attached as text, or refused when it isn't text. */
export const ChatImageTypeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ChatImageType = z.infer<typeof ChatImageTypeSchema>;

/** The name of a file from the chat in the project's chat files folder: directly in it, and never a hidden file. */
export const ChatFileNameSchema = z
  .string()
  .max(300)
  .regex(/^[^./\\][^/\\]*$/);

/** Where a short-lived version of LarkCode saved chat files: the project's own `assets/` folder. */
const LegacyChatAssetPathSchema = z
  .string()
  .max(300)
  .regex(/^assets\/[^./\\][^/\\]*$/);

/**
 * A file the user attached to a chat message. `id` is the SHA-256 of its bytes and an extension for its kind. `file`
 * is its name in the project's chat files folder. Without one (or a `path`) it is in the state folder's `attachments/`,
 * named by its `id`: secrets, which the models can't look up later, and files attached to old messages.
 */
export const ChatAttachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("image"),
    id: z.string().regex(/^[0-9a-f]{64}\.(png|jpg|gif|webp)$/),
    /** The file's name on the user's computer, without its folder (or a made-up one for a pasted image). */
    name: z.string().min(1).max(255),
    mediaType: ChatImageTypeSchema,
    bytes: z.int().min(1).max(MAX_IMAGE_ATTACHMENT_BYTES),
    file: ChatFileNameSchema.optional(),
    path: LegacyChatAssetPathSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("text"),
    id: z.string().regex(/^[0-9a-f]{64}\.txt$/),
    name: z.string().min(1).max(255),
    bytes: z.int().min(0).max(MAX_TEXT_ATTACHMENT_BYTES),
    file: ChatFileNameSchema.optional(),
    path: LegacyChatAssetPathSchema.optional(),
  }),
]);
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

/**
 * A file the user is attaching to a chat message, as a client sends it: its name and its bytes, base64-encoded.
 * LarkCode works out from the bytes whether it is an image or text, and refuses anything else.
 */
export const ChatAttachmentUploadSchema = z.strictObject({
  name: z.string().trim().min(1).max(255),
  data: z.base64().max(Math.ceil(MAX_IMAGE_ATTACHMENT_BYTES / 3) * 4),
});
export type ChatAttachmentUpload = z.infer<typeof ChatAttachmentUploadSchema>;

/** What a file's bytes turned out to be: an image the models can read, text, or neither. */
export type SniffedAttachment =
  | { kind: "image"; mediaType: ChatImageType }
  | { kind: "text"; text: string }
  | { kind: "unsupported" };

/**
 * What `bytes` hold, judged from the bytes alone (a file's name or the type a client claims can be wrong): a PNG,
 * JPEG, GIF or WebP image, UTF-8 text with no NUL characters, or something else. Pure, so the desktop app can check a
 * file as it is attached and core can check it again when it arrives.
 */
export function sniffAttachment(bytes: Uint8Array): SniffedAttachment {
  const mediaType = sniffImageType(bytes);
  if (mediaType) return { kind: "image", mediaType };
  try {
    // `fatal` makes invalid UTF-8 throw rather than turn into replacement characters.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? { kind: "unsupported" } : { kind: "text", text };
  } catch {
    return { kind: "unsupported" };
  }
}

function sniffImageType(bytes: Uint8Array): ChatImageType | undefined {
  const startsWith = (offset: number, ...expected: number[]) => expected.every((b, i) => bytes[offset + i] === b);
  const ascii = (offset: number, text: string) => startsWith(offset, ...[...text].map((c) => c.charCodeAt(0)));
  if (startsWith(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (startsWith(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  return undefined;
}

/** The largest a file of this kind may be, in bytes. */
export function maxAttachmentBytes(kind: "image" | "text"): number {
  return kind === "image" ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_TEXT_ATTACHMENT_BYTES;
}

/** "3.2 MB", "120 KB" or "512 bytes". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return t`${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  if (bytes >= 1024) return t`${Math.round(bytes / 1024)} KB`;
  return t`${bytes} bytes`;
}

/** Why a file can't be attached, in a sentence naming it. */
export function unsupportedAttachmentMessage(name: string): string {
  return t`Can't attach \`${name}\`: LarkCode can attach images (PNG, JPEG, GIF or WebP) and text files, and this is neither.`;
}

/** Why a file is too big to attach, in a sentence naming it. */
export function oversizedAttachmentMessage(name: string, kind: "image" | "text", bytes: number): string {
  const limit = formatBytes(maxAttachmentBytes(kind));
  return kind === "image"
    ? t`Can't attach \`${name}\`: it is ${formatBytes(bytes)}, and images can be at most ${limit}.`
    : t`Can't attach \`${name}\`: it is ${formatBytes(bytes)}, and text files can be at most ${limit}. Attach the part that matters.`;
}

/**
 * What a file's whole content is when it stands for a file the user sent in the chat (see `chatFileStandIn`). Models
 * put it in quotes or end it with a colon now and then, which no file's name has.
 */
const CHAT_FILE_STAND_IN = /^\s*[`"]?larkcode-file:([^\r\n]+?)[`":]*\s*$/;

/**
 * The content a model gives a project file to say it is the chat file `name`: LarkCode writes the file's real bytes in
 * its place, so a model can add a picture it could never write out.
 */
export function chatFileStandIn(name: string): string {
  return `larkcode-file:${name}`;
}

/** The chat file that `content` stands for (see `chatFileStandIn`), or undefined when it is ordinary content. */
export function chatFileNamed(content: string): string | undefined {
  const name = CHAT_FILE_STAND_IN.exec(content)?.[1];
  return name !== undefined && ChatFileNameSchema.safeParse(name).success ? name : undefined;
}

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MessageImage } from "@larkcode/providers";
import {
  type ChatAttachment,
  ChatAttachmentSchema,
  type ChatAttachmentUpload,
  type ChatImageType,
  type ChatTurn,
  formatBytes,
  MAX_CHAT_ATTACHMENTS,
  MAX_TEXT_ATTACHMENTS_TOTAL_BYTES,
  maxAttachmentBytes,
  oversizedAttachmentMessage,
  sniffAttachment,
  unsupportedAttachmentMessage,
} from "@larkcode/schema";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { HarnessStore } from "./store.js";

/** The folder inside `.harness/` that keeps the files attached to chat messages. */
export const ATTACHMENTS_DIR = "attachments";

/** The file extension each image type is saved with. */
const IMAGE_EXTENSIONS: Record<ChatImageType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** A file name without any folder, for showing and for the prompt. */
function displayName(name: string): string {
  return basename(name.replaceAll("\\", "/")).trim() || "attachment";
}

/**
 * Checks the files attached to a chat message and saves the new ones in `.harness/attachments/`, named by the SHA-256
 * of their bytes; files an earlier message saved (sent again, as when a message is resumed) are kept as they are.
 * Images (PNG, JPEG, GIF, WebP) and UTF-8 text files are accepted, within the size limits in `@larkcode/schema`.
 * Returns the attachments in the order given.
 * @throws LarkCodeError naming the file, when one is too big or neither an image nor text, or there are too many.
 */
export async function saveChatAttachments(
  projectRoot: string,
  items: readonly (ChatAttachmentUpload | ChatAttachment)[],
): Promise<ChatAttachment[]> {
  if (items.length > MAX_CHAT_ATTACHMENTS) {
    throw new LarkCodeError(`A message can carry at most ${MAX_CHAT_ATTACHMENTS} files; this one has ${items.length}.`);
  }
  const files = items.map((item) => {
    if (!("data" in item)) return { attachment: item, bytes: undefined };
    const bytes = Buffer.from(item.data, "base64");
    return { attachment: describeUpload(displayName(item.name), bytes), bytes };
  });
  let textBytes = 0;
  for (const { attachment } of files) if (attachment.kind === "text") textBytes += attachment.bytes;
  if (textBytes > MAX_TEXT_ATTACHMENTS_TOTAL_BYTES) {
    throw new LarkCodeError(
      `The text files on this message add up to ${formatBytes(textBytes)}; the limit is ${formatBytes(MAX_TEXT_ATTACHMENTS_TOTAL_BYTES)}. Attach fewer or smaller files, or the parts that matter.`,
    );
  }
  const dir = new HarnessStore(projectRoot).path(ATTACHMENTS_DIR);
  await mkdir(dir, { recursive: true });
  await Promise.all(files.map(({ attachment, bytes }) => (bytes ? writeOnce(dir, attachment.id, bytes) : undefined)));
  return files.map((file) => file.attachment);
}

/** The attachment record for one file, checked against the limits for its kind. */
function describeUpload(name: string, bytes: Buffer): ChatAttachment {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const sniffed = sniffAttachment(bytes);
  if (sniffed.kind === "unsupported") throw new LarkCodeError(unsupportedAttachmentMessage(name));
  if (bytes.length > maxAttachmentBytes(sniffed.kind)) {
    throw new LarkCodeError(oversizedAttachmentMessage(name, sniffed.kind, bytes.length));
  }
  return ChatAttachmentSchema.parse(
    sniffed.kind === "image"
      ? {
          kind: "image",
          id: `${hash}.${IMAGE_EXTENSIONS[sniffed.mediaType]}`,
          name,
          mediaType: sniffed.mediaType,
          bytes: bytes.length,
        }
      : { kind: "text", id: `${hash}.txt`, name, bytes: bytes.length },
  );
}

/** Writes `bytes` to `dir/id` unless it is there already, through a temporary file so a crash leaves no half file. */
async function writeOnce(dir: string, id: string, bytes: Uint8Array): Promise<void> {
  const target = join(dir, id);
  const temporary = join(dir, `.${id}.${randomUUID()}.tmp`);
  await writeFile(temporary, bytes);
  try {
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Attached files read back for the models: the images to send, and the text files to quote in the prompt. */
export interface LoadedAttachments {
  attachments: readonly ChatAttachment[];
  images: readonly MessageImage[];
  texts: readonly { name: string; text: string }[];
}

/** No attachments. */
export const NO_ATTACHMENTS: LoadedAttachments = { attachments: [], images: [], texts: [] };

/**
 * Reads the saved files of `attachments` back from `.harness/attachments/`.
 * @throws LarkCodeError when one is missing or no longer matches what was attached.
 */
export async function loadChatAttachments(
  projectRoot: string,
  attachments: readonly ChatAttachment[],
): Promise<LoadedAttachments> {
  if (attachments.length === 0) return NO_ATTACHMENTS;
  const files = await Promise.all(
    attachments.map(async (attachment) => ({ attachment, bytes: await readSaved(projectRoot, attachment) })),
  );
  return {
    attachments,
    images: files.flatMap(({ attachment, bytes }) =>
      attachment.kind === "image" ? [{ mediaType: attachment.mediaType, data: bytes.toString("base64") }] : [],
    ),
    texts: files.flatMap(({ attachment, bytes }) =>
      attachment.kind === "text" ? [{ name: attachment.name, text: bytes.toString("utf8") }] : [],
    ),
  };
}

async function readSaved(projectRoot: string, attachment: ChatAttachment): Promise<Buffer> {
  const path = new HarnessStore(projectRoot).path(join(ATTACHMENTS_DIR, attachment.id));
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
    throw new LarkCodeError(
      `The attached file \`${attachment.name}\` is no longer in .harness/attachments. Attach it again.`,
      { cause: err },
    );
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (!attachment.id.startsWith(hash)) {
    throw new LarkCodeError(
      `The attached file \`${attachment.name}\` in .harness/attachments was changed after it was attached. Attach it again.`,
    );
  }
  return bytes;
}

/**
 * The image a chat message carried, for the chat to show: its type and its bytes, base64-encoded.
 * @throws LarkCodeError when `attachment` isn't an image, or its file is missing or changed.
 */
export async function readChatImage(
  projectRoot: string,
  attachment: ChatAttachment,
): Promise<{ mediaType: ChatImageType; data: string }> {
  if (attachment.kind !== "image") throw new LarkCodeError(`\`${attachment.name}\` is not an image.`);
  const bytes = await readSaved(projectRoot, attachment);
  return { mediaType: attachment.mediaType, data: bytes.toString("base64") };
}

/**
 * `message` as the models read it: the user's text, the names of the attached images in the order they are sent,
 * and each attached text file quoted in full in a fence longer than any it contains.
 */
export function withAttachments(message: string, loaded: LoadedAttachments): string {
  const parts = [message];
  const imageNames = loaded.attachments.filter((a) => a.kind === "image").map((a) => `\`${a.name}\``);
  if (imageNames.length > 0) {
    parts.push(
      `${imageNames.length === 1 ? "The user attached an image" : "The user attached images, in this order"}: ` +
        `${imageNames.join(", ")}. Later steps only read what you write, never the images, so say what in them ` +
        "matters wherever you rely on it.",
    );
  }
  for (const { name, text } of loaded.texts) {
    const longestRun = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
    const fence = "`".repeat(longestRun + 1);
    parts.push(`The user attached the file \`${name}\`:\n${fence}\n${text.replace(/\n$/, "")}\n${fence}`);
  }
  return parts.join("\n\n");
}

/** A short note of what a message had attached, for the conversation history the models see, or "" for none. */
export function attachmentNote(attachments: readonly ChatAttachment[] | undefined): string {
  if (!attachments || attachments.length === 0) return "";
  return ` [attached: ${attachments.map((a) => a.name).join(", ")}]`;
}

/**
 * Deletes the saved files that only `dropped` turns used, once those turns have left the chat. Files another turn,
 * still kept, also used stay.
 */
export async function removeUnusedAttachments(
  projectRoot: string,
  kept: readonly ChatTurn[],
  dropped: readonly ChatTurn[],
): Promise<void> {
  const idsOf = (turns: readonly ChatTurn[]) =>
    new Set(turns.flatMap((t) => (t.trigger.type === "message" ? (t.trigger.attachments ?? []) : []).map((a) => a.id)));
  const keptIds = idsOf(kept);
  const unused = [...idsOf(dropped)].filter((id) => !keptIds.has(id));
  const store = new HarnessStore(projectRoot);
  await Promise.all(unused.map((id) => rm(store.path(join(ATTACHMENTS_DIR, id)), { force: true })));
}

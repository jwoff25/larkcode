import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { t } from "@larkcode/i18n";
import type { MessageImage } from "@larkcode/providers";
import {
  type ChatAttachment,
  ChatAttachmentSchema,
  type ChatAttachmentUpload,
  type ChatImageType,
  type ChatTurn,
  chatFileStandIn,
  formatBytes,
  MAX_CHAT_ATTACHMENTS,
  MAX_TEXT_ATTACHMENTS_TOTAL_BYTES,
  maxAttachmentBytes,
  oversizedAttachmentMessage,
  sniffAttachment,
  unsupportedAttachmentMessage,
} from "@larkcode/schema";
import { chatFilesDir, IMAGE_EXTENSIONS, saveChatFiles } from "./chat-files.js";
import { fenced } from "./code-selection.js";
import { isEnvFile } from "./env-files.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { safeProjectPath } from "./project-files.js";
import { ATTACHMENTS_DIR, HarnessStore } from "./store.js";

/** A file name without any folder, for showing and for the prompt. */
function displayName(name: string): string {
  return basename(name.replaceAll("\\", "/")).trim() || "attachment";
}

/**
 * Checks the files attached to a chat message and saves the new ones in the project's chat files folder (see
 * `saveChatFiles`), outside the project, where the models can look them up later and code can bring them in. Secrets
 * (env files, private keys) go to `ATTACHMENTS_DIR` instead, so no model is told about them again. Files an earlier
 * message saved (sent again, as when a message is resumed) are kept as they are.
 * Images (PNG, JPEG, GIF, WebP) and UTF-8 text files are accepted, within the size limits in `@larkcode/schema`.
 * Returns the attachments in the order given.
 * @throws LarkCodeError naming the file, when one is too big or neither an image nor text, or there are too many.
 */
export async function saveChatAttachments(
  projectRoot: string,
  items: readonly (ChatAttachmentUpload | ChatAttachment)[],
): Promise<ChatAttachment[]> {
  if (items.length > MAX_CHAT_ATTACHMENTS) {
    throw new LarkCodeError(
      t`A message can carry at most ${MAX_CHAT_ATTACHMENTS} files; this one has ${items.length}.`,
    );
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
      t`The text files on this message add up to ${formatBytes(textBytes)}; the limit is ${formatBytes(MAX_TEXT_ATTACHMENTS_TOTAL_BYTES)}. Attach fewer or smaller files, or the parts that matter.`,
    );
  }
  const uploads = files.flatMap(({ attachment, bytes }) => (bytes ? [{ attachment, bytes }] : []));
  const secrets = uploads.filter(({ attachment, bytes }) => isSecretFile(attachment.name, bytes));
  const shared = uploads.filter((file) => !secrets.includes(file));
  if (secrets.length > 0) {
    const dir = new HarnessStore(projectRoot).path(ATTACHMENTS_DIR);
    await mkdir(dir, { recursive: true });
    await Promise.all(secrets.map(({ attachment, bytes }) => writeOnce(dir, attachment.id, bytes)));
  }
  const names = await saveChatFiles(projectRoot, shared);
  const nameOf = new Map(shared.map((file, i) => [file.attachment, names[i]] as const));
  return files.map(({ attachment }) => {
    const file = nameOf.get(attachment);
    return file === undefined ? attachment : { ...attachment, file };
  });
}

/** Whether a file holds secrets: an env file or a private key, by its name or what is in it. */
function isSecretFile(name: string, bytes: Buffer): boolean {
  return (
    isEnvFile(name) || /\.(pem|key|p8)$|^id_(rsa|dsa|ecdsa|ed25519)$/i.test(name) || bytes.includes("PRIVATE KEY-----")
  );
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
  texts: readonly { name: string; text: string; file?: string }[];
}

/** No attachments. */
export const NO_ATTACHMENTS: LoadedAttachments = { attachments: [], images: [], texts: [] };

/**
 * Reads the saved files of `attachments` back from where each was saved.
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
      attachment.kind === "text"
        ? [
            {
              name: attachment.name,
              text: bytes.toString("utf8"),
              ...(attachment.file === undefined ? {} : { file: attachment.file }),
            },
          ]
        : [],
    ),
  };
}

/** Where an attachment was saved, absolute. */
async function savedPath(projectRoot: string, attachment: ChatAttachment): Promise<string> {
  if (attachment.file !== undefined) return join(chatFilesDir(projectRoot), attachment.file);
  if (attachment.path !== undefined) return safeProjectPath(projectRoot, attachment.path);
  return new HarnessStore(projectRoot).path(join(ATTACHMENTS_DIR, attachment.id));
}

async function readSaved(projectRoot: string, attachment: ChatAttachment): Promise<Buffer> {
  const path = await savedPath(projectRoot, attachment);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
    throw new LarkCodeError(
      t`The attached file \`${attachment.name}\` is no longer where LarkCode saved it (${path}). Attach it again.`,
      {
        cause: err,
      },
    );
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (!attachment.id.startsWith(hash)) {
    throw new LarkCodeError(
      t`The attached file \`${attachment.name}\` (${path}) was changed after it was attached. Attach it again.`,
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
  if (attachment.kind !== "image") throw new LarkCodeError(t`\`${attachment.name}\` is not an image.`);
  const bytes = await readSaved(projectRoot, attachment);
  return { mediaType: attachment.mediaType, data: bytes.toString("base64") };
}

/**
 * `message` as the models read it: the user's text, the names of the attached images in the order they are sent,
 * and each attached text file quoted in full in a fence longer than any it contains.
 */
export function withAttachments(message: string, loaded: LoadedAttachments): string {
  const parts = [message];
  const images = loaded.attachments.filter((a) => a.kind === "image");
  const imageNames = images.map((a) => `\`${a.name}\`${savedAs(a)}`);
  if (imageNames.length > 0) {
    parts.push(
      `${imageNames.length === 1 ? "The user attached an image" : "The user attached images, in this order"}: ` +
        `${imageNames.join(", ")}. Later steps only read what you write, never the images, so say what in them ` +
        "matters wherever you rely on it." +
        (images.some((a) => a.file !== undefined)
          ? " If the app itself should show an image, such as a logo or a photo, say so and give its stand-in: the step " +
            "that writes the code puts the real file in the project with it, so no one redraws it."
          : ""),
    );
  }
  for (const { name, text, file } of loaded.texts) {
    parts.push(`The user attached the file \`${name}\`${savedAs({ file })}:\n${fenced(text)}`);
  }
  return parts.join("\n\n");
}

/** How code brings an attachment into the project, for the prompt, or "" when it can't. */
function savedAs({ file }: Pick<ChatAttachment, "file">): string {
  return file === undefined ? "" : ` (stand-in \`${chatFileStandIn(file)}\`)`;
}

/** A short note of what a message had attached, for the conversation history the models see, or "" for none. */
export function attachmentNote(attachments: readonly ChatAttachment[] | undefined): string {
  if (!attachments || attachments.length === 0) return "";
  return ` [attached: ${attachments.map((a) => (a.file === undefined || a.file === a.name ? a.name : `${a.name} (kept as ${a.file})`)).join(", ")}]`;
}

/**
 * Deletes the files in `ATTACHMENTS_DIR` that only `dropped` turns used, once those turns have left the chat.
 * Files another turn, still kept, or a big request that waits also used stay, and so does everything in the chat files folder.
 */
export async function removeUnusedAttachments(
  projectRoot: string,
  kept: readonly ChatTurn[],
  dropped: readonly ChatTurn[],
): Promise<void> {
  const idsOf = (turns: readonly ChatTurn[]) =>
    new Set(turns.flatMap((t) => (t.trigger.type === "message" ? (t.trigger.attachments ?? []) : []).map((a) => a.id)));
  const store = new HarnessStore(projectRoot);
  const keptIds = idsOf(kept);
  // A big request that waits still needs the files sent with it, however long ago that was.
  for (const { attachments } of (await store.readBigRequests()).requests)
    for (const { id } of attachments) keptIds.add(id);
  const unused = [...idsOf(dropped)].filter((id) => !keptIds.has(id));
  await Promise.all(unused.map((id) => rm(store.path(join(ATTACHMENTS_DIR, id)), { force: true })));
}

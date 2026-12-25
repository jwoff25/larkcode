import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type ChatAttachment, ChatFileNameSchema, type ChatImageType, chatFileNamed } from "@larkcode/schema";
import { hasErrorCode } from "./errors.js";
import { ATTACHMENTS_DIR, CHAT_FILES_DIR, HarnessStore } from "./store.js";

/** The file extension each image type is saved with. */
export const IMAGE_EXTENSIONS: Record<ChatImageType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Extensions each image type may already have. */
const IMAGE_NAME_PATTERN: Record<ChatImageType, RegExp> = {
  "image/png": /\.png$/i,
  "image/jpeg": /\.jpe?g$/i,
  "image/gif": /\.gif$/i,
  "image/webp": /\.webp$/i,
};

/** Names Windows reserves for devices, whatever their extension. */
const RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Longest name, without its extension, that a saved file keeps. */
const MAX_STEM_LENGTH = 80;

/**
 * The name to save an attached file under: the user's, made safe on every OS and easy to write in code (no spaces, not
 * hidden), with the extension its contents call for.
 */
export function chatFileName(attachment: ChatAttachment): string {
  const cleaned = attachment.name
    .normalize("NFC")
    .replace(/[<>:"/\\|?*`\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  const safe = RESERVED_NAME_PATTERN.test(cleaned) ? `file-${cleaned}` : cleaned || "file";
  const extension = extname(safe);
  const shorten = (stem: string) => [...stem].slice(0, MAX_STEM_LENGTH).join("");
  if (attachment.kind === "image") {
    if (IMAGE_NAME_PATTERN[attachment.mediaType].test(safe))
      return shorten(safe.slice(0, -extension.length)) + extension;
    const stem = Object.values(IMAGE_NAME_PATTERN).some((p) => p.test(safe)) ? safe.slice(0, -extension.length) : safe;
    return `${shorten(stem)}.${IMAGE_EXTENSIONS[attachment.mediaType]}`;
  }
  return shorten(safe.slice(0, safe.length - extension.length)) + extension;
}

/** The folder that keeps the files the user sent in the project's chat: outside the project, in its state folder. */
export function chatFilesDir(projectRoot: string): string {
  return new HarnessStore(projectRoot).path(CHAT_FILES_DIR);
}

/**
 * The names of the files the user has sent in the project's chat, sorted: the ones in `chatFilesDir`, then the pictures
 * an older version kept in the attachments folder (only pictures, since env files and keys are there as well).
 */
export async function listChatFiles(projectRoot: string): Promise<string[]> {
  return [...(await fileNames(chatFilesDir(projectRoot))), ...(await listOlderChatImages(projectRoot))];
}

/** The names of the pictures older versions kept in the attachments folder, sorted. */
export async function listOlderChatImages(projectRoot: string): Promise<string[]> {
  const names = await fileNames(olderChatFilesDir(projectRoot));
  return names.filter((name) => Object.values(IMAGE_NAME_PATTERN).some((pattern) => pattern.test(name)));
}

/** The folder older versions kept chat files in, named by a hash of their contents. */
export function olderChatFilesDir(projectRoot: string): string {
  return new HarnessStore(projectRoot).path(ATTACHMENTS_DIR);
}

/** The names of the files in `dir` that can be chat files, sorted; none when it doesn't exist. */
async function fileNames(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && ChatFileNameSchema.safeParse(entry.name).success)
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return [];
    throw err;
  }
}

/** The bytes of the chat file `name`, or undefined when there is none. */
export async function readChatFile(projectRoot: string, name: string): Promise<Buffer | undefined> {
  if (!ChatFileNameSchema.safeParse(name).success) return undefined;
  const bytes = await readIfFile(join(chatFilesDir(projectRoot), name));
  if (bytes !== undefined || !(await listOlderChatImages(projectRoot)).includes(name)) return bytes;
  return readIfFile(join(olderChatFilesDir(projectRoot), name));
}

/**
 * The chat files that `files` stand for (see `chatFileStandIn`) and that don't exist, as problems for the model that
 * wrote them.
 */
export async function missingChatFileIssues(
  projectRoot: string,
  files: readonly { path: string; content: string }[],
): Promise<string[]> {
  const named = files.flatMap(({ path, content }) => {
    const name = chatFileNamed(content);
    return name === undefined ? [] : [{ path, name }];
  });
  if (named.length === 0) return [];
  const known = await listChatFiles(projectRoot);
  const list = known.length === 0 ? "The user hasn't sent any." : `The files they sent are ${known.join(", ")}.`;
  return named
    .filter(({ name }) => !known.includes(name))
    .map(({ path, name }) => `${path} stands for ${name}, which isn't a file the user sent. ${list}`);
}

/**
 * Saves files the user attached to a chat message in the project's chat files folder under their own names, and returns
 * those names in order. Never overwrites: a name another file has gets a number (`logo-2.png`), and a file already
 * there with the same contents is reused.
 */
export async function saveChatFiles(
  projectRoot: string,
  files: readonly { attachment: ChatAttachment; bytes: Buffer }[],
): Promise<string[]> {
  const dir = chatFilesDir(projectRoot);
  const names: string[] = [];
  // One at a time: two files on one message can have the same name.
  for (const { attachment, bytes } of files) names.push(await saveUnderFreeName(dir, chatFileName(attachment), bytes));
  return names;
}

async function saveUnderFreeName(dir: string, wanted: string, bytes: Buffer): Promise<string> {
  await mkdir(dir, { recursive: true });
  const extension = extname(wanted);
  const stem = wanted.slice(0, wanted.length - extension.length);
  for (let number = 1; ; number++) {
    const name = number === 1 ? wanted : `${stem}-${number}${extension}`;
    const target = join(dir, name);
    try {
      // "wx" fails when the file exists, so nothing sent before is ever overwritten.
      await writeFile(target, bytes, { flag: "wx" });
      return name;
    } catch (err) {
      if (!hasErrorCode(err, "EEXIST")) {
        // Don't leave half a file, such as when the disk is full.
        if (!hasErrorCode(err, "EISDIR")) await rm(target, { force: true });
        throw err;
      }
      const existing = await readIfFile(target);
      if (existing?.equals(bytes)) return name;
    }
  }
}

/** A file's bytes, or undefined when there is no file at `path`. */
async function readIfFile(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR") || hasErrorCode(err, "EISDIR")) return undefined;
    throw err;
  }
}

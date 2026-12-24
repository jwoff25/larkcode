import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { CHAT_ASSETS_DIR, type ChatAttachment, type ChatImageType } from "@larkcode/schema";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import { hasErrorCode } from "./errors.js";
import { safeProjectPath } from "./project-files.js";
import { HarnessStore } from "./store.js";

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

/**
 * Text files that keep their extension: pictures, documents and data. Others, such as source code, get `.txt` added,
 * so the project's compiler, linter and test runner don't pick up a file the user only sent for the models to read.
 */
const TEXT_ASSET_PATTERN = /\.(svg|md|markdown|txt|csv|tsv|json|geojson|ya?ml|xml|html?|css|log|srt|vtt)$/i;

/** Names that tools act on wherever they are: agents' instructions, skills and package manifests. */
const ACTIVE_NAME_PATTERN = /^((claude|claude\.local|agents|skill)\.md|(package|tsconfig|jsconfig)\.json)$/i;

/** Names Windows reserves for devices, whatever their extension. */
const RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Longest name, without its extension, that a saved file keeps. */
const MAX_STEM_LENGTH = 80;

/**
 * The name to save an attached file under: the user's, made safe on every OS and easy to write in code (no spaces, not
 * hidden), with the extension its contents call for.
 */
export function assetFileName(attachment: ChatAttachment): string {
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
  if (TEXT_ASSET_PATTERN.test(safe) && !ACTIVE_NAME_PATTERN.test(safe)) {
    return shorten(safe.slice(0, -extension.length)) + extension;
  }
  return `${shorten(safe)}.txt`;
}

/**
 * Saves files the user attached to a chat message in the project's `assets/` folder under their own names, and returns
 * their project paths in order. Never overwrites: a name another file has gets a number (`logo-2.png`), and a file
 * already there with the same contents is reused. Records them in `chat-assets.json`, so adding one while a chunk is
 * under review doesn't count as an edit to it (see `userEditsPathspec`).
 * @throws LarkCodeError when `assets` is a symbolic link, which could point outside the project.
 */
export async function saveChatAssets(
  projectRoot: string,
  files: readonly { attachment: ChatAttachment; bytes: Buffer }[],
): Promise<string[]> {
  if (files.length === 0) return [];
  const store = new HarnessStore(projectRoot);
  const saved: { path: string; sha256: string; isNew: boolean }[] = [];
  // One at a time: two files on one message can have the same name.
  for (const { attachment, bytes } of files) {
    saved.push({ ...(await saveUnderFreeName(projectRoot, assetFileName(attachment), bytes)), sha256: sha256(bytes) });
  }
  const added = saved.filter((file) => file.isNew).map(({ path, sha256 }) => ({ path, sha256 }));
  if (added.length > 0) {
    const { files: known } = await store.readChatAssets();
    const kept = known.filter((file) => !added.some((a) => a.path === file.path));
    await store.writeChatAssets({ files: [...kept, ...added] });
  }
  return saved.map((file) => file.path);
}

async function saveUnderFreeName(
  projectRoot: string,
  name: string,
  bytes: Buffer,
): Promise<{ path: string; isNew: boolean }> {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let number = 1; ; number++) {
    const path = `${CHAT_ASSETS_DIR}/${number === 1 ? name : `${stem}-${number}${extension}`}`;
    const target = await safeProjectPath(projectRoot, path);
    await mkdir(dirname(target), { recursive: true });
    try {
      // "wx" fails when the file exists, so nothing of the user's is ever overwritten.
      await writeFile(target, bytes, { flag: "wx" });
      return { path, isNew: true };
    } catch (err) {
      if (!hasErrorCode(err, "EEXIST")) {
        // Don't leave half a file, such as when the disk is full.
        if (!hasErrorCode(err, "EISDIR")) await rm(target, { force: true });
        throw err;
      }
      const existing = await readIfFile(target);
      if (existing?.equals(bytes)) return { path, isNew: false };
    }
  }
}

/**
 * The project as a git pathspec for finding the user's edits: everything but `.harness/` and the files their chat
 * messages added to `assets/`, as long as those are as they were attached. One they have changed since counts again.
 */
export async function userEditsPathspec(projectRoot: string): Promise<readonly string[]> {
  const { files } = await new HarnessStore(projectRoot).readChatAssets();
  const untouched = await Promise.all(
    files.map(async (file) => {
      const bytes = await readIfFile(await safeProjectPath(projectRoot, file.path));
      return bytes !== undefined && sha256(bytes) === file.sha256 ? [`:(exclude,literal)${file.path}`] : [];
    }),
  );
  return [...PROJECT_PATHSPEC, ...untouched.flat()];
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

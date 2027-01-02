import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { t } from "@larkcode/i18n";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { WritablePathSchema } from "./file-content.js";
import { assertNotReadOnly } from "./read-only.js";
import { atomicWrite, HarnessStore } from "./store.js";

/**
 * The absolute path of a project file core is about to write or remove. Refuses paths outside the project, inside
 * `.git/` or `HARNESS_DIR`, and any path that goes through a symbolic link, which could point anywhere.
 * Refuses everything while the chat is in explain mode.
 * @throws LarkCodeError when the path isn't safe to write; ReadOnlyModeError in explain mode.
 */
async function writableTarget(root: string, path: string): Promise<string> {
  await assertNotReadOnly(new HarnessStore(root), t`write ${path}`);
  return safeProjectPath(root, path);
}

/**
 * The absolute path of project file `path`, checked as `writableTarget` does but in every mode: for a file the user
 * hands over themselves, which explain mode doesn't stop.
 * @throws LarkCodeError when the path isn't safe to write.
 */
export async function safeProjectPath(root: string, path: string): Promise<string> {
  const parsed = WritablePathSchema.safeParse(path);
  if (!parsed.success)
    throw new LarkCodeError(t`LarkCode won't write ${JSON.stringify(path)}: it isn't a project file.`);
  const parts = path.split("/");
  for (let depth = 1; depth <= parts.length; depth++) {
    const partial = join(root, ...parts.slice(0, depth));
    let isLink: boolean;
    try {
      isLink = (await lstat(partial)).isSymbolicLink();
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) break; // nothing exists from here down, so nothing can be a link
      throw err;
    }
    if (isLink)
      throw new LarkCodeError(t`LarkCode won't write ${path}: ${parts.slice(0, depth).join("/")} is a symbolic link.`);
  }
  return join(root, ...parts);
}

/**
 * Checks that core may write `path`, without writing it.
 * @throws LarkCodeError when the path isn't safe to write, such as one that goes through a symbolic link.
 */
export async function assertWritable(root: string, path: string): Promise<void> {
  await writableTarget(root, path);
}

/** Writes one project file (creating its folders), atomically, after checking the path is safe. */
export async function writeProjectFile(root: string, path: string, content: string | Uint8Array): Promise<void> {
  await atomicWrite(await writableTarget(root, path), content);
}

/** Removes one project file, after checking the path is safe. Missing files are fine. */
export async function removeProjectFile(root: string, path: string): Promise<void> {
  await rm(await writableTarget(root, path), { force: true });
}

import { realpath } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isEnvFile, isInside } from "@larkcode/core";
import { t } from "@larkcode/i18n";

// A preview opened from a file is a page a model wrote. Chromium lets such a page read any file on the computer, so
// every file it asks for is checked here first. Kept free of Electron imports so it can be tested on its own.

/** What a preview gets when it asks for a file: the address to load, or why it may not have it. */
export type PreviewFile = { ok: true; url: string } | { ok: false; reason: string };

/**
 * Finds the file at `url` for a preview that may only load what is in `folder` (nothing when undefined). Links are
 * followed first, so one in the folder can't lead out of it. Env files are refused as well: the folder a chunk is
 * checked in has the user's own values in them.
 */
export async function previewFile(url: string, folder: string | undefined): Promise<PreviewFile> {
  if (folder === undefined || !isFileInFolder(url, folder)) return refused(url, t`is outside the project`);
  let path: string;
  let root: string;
  try {
    [path, root] = await Promise.all([realpath(fileURLToPath(url)), realpath(folder)]);
  } catch {
    // Missing, or a link that leads nowhere: the page can't have it either way.
    return refused(url, t`doesn't exist or can't be read`);
  }
  if (!isInside(root, path)) return refused(url, t`is outside the project`);
  if (isEnvFile(pathToFileURL(path).pathname)) return refused(url, t`is an env file`);
  return { ok: true, url: pathToFileURL(path).href };
}

/** Whether a preview of `pageUrl` may go to `target`: a page of the same site, or for a file one in `folder`. */
export function mayOpen(target: string, pageUrl: string, folder: string | undefined): boolean {
  if (!URL.canParse(target)) return false;
  const { protocol, origin } = new URL(target);
  const page = new URL(pageUrl);
  if (protocol !== page.protocol) return false;
  // Every file URL has the same origin ("null"), so files go by their folder.
  return protocol === "file:" ? folder !== undefined && isFileInFolder(target, folder) : origin === page.origin;
}

function isFileInFolder(url: string, folder: string): boolean {
  try {
    return isInside(folder, fileURLToPath(url));
  } catch {
    // Not a file URL, or one that names no path on this computer (a host, an encoded slash).
    return false;
  }
}

function refused(url: string, why: string): PreviewFile {
  return { ok: false, reason: t`The page couldn't load ${url}: it ${why}.` };
}

import { fileKind, type PlanChunk } from "@larkcode/schema";
import { linesAround } from "./changed-lines.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import type { GitHelper } from "./git.js";

const STYLESHEET = /\.(?:css|scss|sass|less|styl)$/i;

/** Text shorter than this turns up in any file, so finding it there says nothing. */
const MIN_TEXT_LENGTH = 3;

/**
 * Tells which of a page's texts are later chunks' to style: ones that aren't in the code this chunk (`baseSha` to
 * `sha`) wrote, but are in a file a later chunk changes. A change to a shared stylesheet alters every old element on
 * the page, which would otherwise count as this chunk's and have it build what the plan leaves for later. A text found
 * in neither isn't a later chunk's.
 */
export async function textsForLater(
  git: GitHelper,
  { baseSha, sha }: { baseSha: string; sha: string },
  laterChunks: readonly PlanChunk[],
): Promise<(text: string) => boolean> {
  const hasMarkup = (path: string) => !STYLESHEET.test(path) && fileKind(path) !== "test";
  const laterPaths = [...new Set(laterChunks.flatMap((chunk) => chunk.files))].filter(hasMarkup);
  if (laterPaths.length === 0) return () => false;
  const [own, later] = await Promise.all([
    git
      .changedFiles(baseSha, sha, PROJECT_PATHSPEC)
      .then((paths) => Promise.all(paths.filter(hasMarkup).map((path) => git.diff(baseSha, sha, [path])))),
    Promise.all(laterPaths.map((path) => git.tryShowFile(sha, path))),
  ]);
  const ownText = squash(own.map(linesAround).join("\n"));
  const laterText = squash(later.map((content) => content ?? "").join("\n"));
  return (text) => {
    const wanted = squash(text);
    return wanted.length >= MIN_TEXT_LENGTH && !ownText.includes(wanted) && laterText.includes(wanted);
  };
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

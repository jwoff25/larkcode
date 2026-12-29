import { posix } from "node:path";
import { fileKind, type PlanChunk } from "@larkcode/schema";
import { linesAround } from "./changed-lines.js";
import { PROJECT_PATHSPEC } from "./chunk-state.js";
import type { GitHelper } from "./git.js";

const STYLESHEET = /\.(?:css|scss|sass|less|styl)$/i;

/** Text shorter than this turns up in any file, so finding it there says nothing. */
const MIN_TEXT_LENGTH = 3;

/**
 * Tells which of a page's texts are later chunks' to style: ones that aren't in the code this chunk (`baseSha` to
 * `sha`) wrote, but are in a file a later chunk changes, or one that file imports (such as a list of examples it
 * shows). A change to a shared stylesheet alters every old element on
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
  const contentsOf = async (paths: readonly string[]) =>
    (await Promise.all(paths.map((path) => git.tryShowFile(sha, path)))).map((content) => content ?? "");
  const [own, later, allPaths] = await Promise.all([
    git
      .changedFiles(baseSha, sha, PROJECT_PATHSPEC)
      .then((paths) => Promise.all(paths.filter(hasMarkup).map((path) => git.diff(baseSha, sha, [path])))),
    contentsOf(laterPaths),
    git.listFilesAt(sha),
  ]);
  const imported = new Set(later.flatMap((content, i) => importedPaths(content, laterPaths[i] ?? "", allPaths)));
  const shown = await contentsOf([...imported].filter((path) => hasMarkup(path) && !laterPaths.includes(path)));
  const ownText = squash(own.map(linesAround).join("\n"));
  const laterText = squash([...later, ...shown].join("\n"));
  return (text) => {
    const wanted = squash(text);
    return wanted.length >= MIN_TEXT_LENGTH && !ownText.includes(wanted) && laterText.includes(wanted);
  };
}

/** The project's own JavaScript or TypeScript files that `content`, the file at `path`, imports. */
function importedPaths(content: string, path: string, allPaths: readonly string[]): string[] {
  const named = [...content.matchAll(/\b(?:from|import|require\()\s*["']([^"']+)["']/g)].map((match) => match[1] ?? "");
  return named.flatMap((name) => {
    const isRelative = name.startsWith(".");
    // An alias such as `@/lib/topics` stands for a folder only the project's settings know, so its end has to match.
    const target = isRelative ? posix.join(posix.dirname(path), name) : name.replace(/^[@~]\//, "");
    if (!isRelative && target === name) return [];
    const base = target.replace(/\.[cm]?jsx?$/, "");
    return allPaths.filter((candidate) => {
      const module = candidate.replace(/(?:\/index)?\.[cm]?[jt]sx?$/, "");
      if (module === candidate) return false;
      return module === base || (!isRelative && module.endsWith(`/${base}`));
    });
  });
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

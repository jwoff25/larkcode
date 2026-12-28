import { PROJECT_PATHSPEC } from "./chunk-state.js";
import type { ExplainedFile } from "./explain.js";
import type { GitHelper } from "./git.js";

/** The files a chunk changed between two commits, each as it reads afterwards and with its diff. */
export async function changedFiles(git: GitHelper, baseSha: string, appliedSha: string): Promise<ExplainedFile[]> {
  const paths = await git.changedFiles(baseSha, appliedSha, PROJECT_PATHSPEC);
  return Promise.all(
    paths.map(async (path) => ({
      path,
      content: await git.tryShowFile(appliedSha, path),
      patch: await git.diff(baseSha, appliedSha, [path]),
    })),
  );
}

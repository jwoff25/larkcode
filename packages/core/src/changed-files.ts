import { PROJECT_PATHSPEC } from "./chunk-state.js";
import type { ExplainedFile } from "./explain.js";
import { isLockfile } from "./generated-files.js";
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

/** `changedFiles` without the lockfiles: what a model reads to say or ask something about a chunk. */
export async function changedCode(git: GitHelper, baseSha: string, appliedSha: string): Promise<ExplainedFile[]> {
  return (await changedFiles(git, baseSha, appliedSha)).filter((file) => !isLockfile(file.path));
}

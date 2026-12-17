import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type ChunkCommit, LarkCodeError, listChunkCommits, revertChunkCommit } from "@larkcode/core";
import { singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

const STATUS_LETTERS: Readonly<Record<ChunkCommit["files"][number]["status"], string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
};

/** `larkcode history [path]`: the approved chunks' commits on the current branch, newest first, with their files. */
export async function historyCommand(args: string[], io: Io): Promise<number> {
  const commits = await listChunkCommits(singlePath("history", args, io));
  if (commits.length === 0) {
    io.out("No chunks are committed on this branch yet. Each chunk you approve becomes a commit.");
    return 0;
  }
  io.out(`${commits.length} chunk commit${commits.length === 1 ? "" : "s"} on this branch, newest first:`);
  for (const commit of commits) {
    const state = commit.reverted === "all" ? " [reverted]" : commit.reverted === "some" ? " [partly reverted]" : "";
    io.out(`  ${commit.sha.slice(0, 7)}  ${commit.title}${state}  (${commit.date.slice(0, 16).replace("T", " ")})`);
    for (const file of commit.files) {
      io.out(`           ${STATUS_LETTERS[file.status]} ${file.path}${file.reverted ? "  (reverted)" : ""}`);
    }
  }
  io.out('Undo one with "larkcode revert <commit>", or only some files with "larkcode revert <commit> <file>...".');
  return 0;
}

/** `larkcode revert <commit> [file...] [--path <project>]`: undoes a chunk commit, or some of its files. */
export async function revertCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { path: { type: "string" } },
  });
  const [commit, ...files] = positionals;
  if (commit === undefined) {
    throw new LarkCodeError(
      'revert needs a chunk commit, such as "larkcode revert 1a2b3c4". See them with "larkcode history".',
    );
  }
  const root = resolve(io.cwd, values.path ?? ".");
  const result = await revertChunkCommit(root, {
    commit,
    ...(files.length > 0 ? { files: files.map(toProjectPath) } : {}),
  });
  io.out(`Reverted ${result.files.join(", ")} with a new commit ${result.sha.slice(0, 7)}.`);
  return 0;
}

/** A file as the user typed it, as the project-relative POSIX path commits list. */
function toProjectPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
}

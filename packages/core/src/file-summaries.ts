import type { ModelProvider } from "@larkcode/providers";
import {
  type Chunk,
  type FileSummary,
  isNewFile,
  MAX_SAVED_FILE_SUMMARIES,
  type Plan,
  type SavedFileSummary,
} from "@larkcode/schema";
import { z } from "zod";
import { LarkCodeError } from "./errors.js";
import {
  type ExplainedFile,
  FILE_SUMMARY_RULE,
  type FileSummaryReply,
  FileSummaryReplySchema,
  renderChangedFile,
  renderSummariesBefore,
} from "./explain.js";
import { isGeneratedFile } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import { hashBlock, noteLines } from "./margin-notes.js";
import { type RolePrompt, runRole } from "./roles.js";
import type { HarnessStore } from "./store.js";
import { writingGuide } from "./writing-guide.js";

/** Plan entries whose `chunk.json`, if any, doesn't describe the project the next chunk builds on. */
const UNDELIVERED: ReadonlySet<Plan["chunks"][number]["status"]> = new Set(["pending", "skipped", "superseded"]);

/**
 * How `files` were summarised before chunk `index`, by path: by the nearest earlier chunk of the plan that changed the
 * file (which covers one still waiting for approval while the next is written ahead), else by an earlier task.
 */
export async function fileSummariesBefore(
  store: HarnessStore,
  plan: Plan,
  index: number,
  files: readonly string[],
): Promise<Map<string, string>> {
  const earlier = plan.chunks.slice(0, index).filter((c) => !UNDELIVERED.has(c.status));
  const [saved, ...chunks] = await Promise.all([
    store.readFileSummaries(),
    ...earlier.map((c) => store.tryReadChunk(c.id)),
  ]);
  const wanted = new Set(files);
  const inOrder = [...saved.files, ...chunks.flatMap((chunk) => chunk?.fileSummaries ?? [])];
  // Later entries replace earlier ones, so the nearest chunk wins.
  return new Map(inOrder.filter((s) => wanted.has(s.file)).map((s) => [s.file, s.summary]));
}

/**
 * The chunk's file summaries: the explainer's, each with how it read before the chunk. Files its reply left out are
 * asked for once more on their own; a file that still has none keeps its earlier summary, or goes without, since a
 * missing summary is no reason to hold up the chunk.
 */
export async function describeFiles(
  explainer: ModelProvider,
  input: {
    files: readonly ExplainedFile[];
    before: ReadonlyMap<string, string>;
    replies: readonly FileSummaryReply[];
    signal?: AbortSignal;
  },
): Promise<FileSummary[]> {
  const { files, before, replies, signal } = input;
  const present = files.filter((f) => f.content !== undefined);
  const byFile = new Map(replies.map((reply) => [reply.file, reply]));
  // Lockfiles and other generated files are long to read again and need no summary.
  const missing = present.filter((f) => !byFile.has(f.path) && !isGeneratedFile(f.path, f.content ?? ""));
  if (missing.length > 0) {
    for (const reply of await askForSummaries(explainer, { files: missing, before, signal })) {
      byFile.set(reply.file, reply);
    }
  }
  return present.flatMap((file): FileSummary[] => {
    const reply = byFile.get(file.path);
    const earlier = isNewFile(file.patch) ? undefined : (before.get(file.path) ?? plainText(reply?.before ?? ""));
    const summary = plainText(reply?.summary ?? "") || earlier;
    return summary ? [{ file: file.path, summary, before: earlier || null }] : [];
  });
}

const FileSummariesReplySchema = z.strictObject({ fileSummaries: z.array(FileSummaryReplySchema) });

interface SummaryRequest {
  files: readonly ExplainedFile[];
  before: ReadonlyMap<string, string>;
}

const FILE_SUMMARIES_PROMPT: RolePrompt<SummaryRequest, z.output<typeof FileSummariesReplySchema>> = {
  role: "explainer",
  name: "file_summaries",
  system:
    "You are the explainer in LarkCode, a coding harness that delivers code to a human in small chunks. Summarise " +
    `the files a chunk changed:\n${FILE_SUMMARY_RULE}\n\n${writingGuide("explanation")}`,
  schema: FileSummariesReplySchema,
  render: ({ files, before }) => [
    { role: "user", content: [...files.map(renderChangedFile), renderSummariesBefore(files, before)].join("\n\n") },
  ],
};

async function askForSummaries(
  explainer: ModelProvider,
  request: SummaryRequest & { signal?: AbortSignal },
): Promise<FileSummaryReply[]> {
  const { signal, ...input } = request;
  try {
    return (await runRole(explainer, FILE_SUMMARIES_PROMPT, input, { signal })).value.fileSummaries;
  } catch (err) {
    // The chunk is already explained; a model that can't write the summaries only leaves them out.
    if (err instanceof LarkCodeError && !signal?.aborted) return [];
    throw err;
  }
}

/** A summary as one plain paragraph: models add Markdown marks and line breaks even when told not to. */
function plainText(text: string): string {
  return text
    .replace(/`|\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The hash that tells whether a file still reads as it did when it was summarised, whatever its line endings. */
export function fileContentHash(content: string): string {
  return hashBlock(noteLines(content));
}

/** Keeps an approved chunk's file summaries for later chunks and tasks, and forgets those of files it deleted. */
export async function saveFileSummaries(store: HarnessStore, git: GitHelper, chunk: Chunk): Promise<void> {
  const contents = new Map(
    await Promise.all(
      chunk.changes.map(async ({ file }) => [file, await git.tryShowFile(chunk.appliedSha, file)] as const),
    ),
  );
  const described = (chunk.fileSummaries ?? []).flatMap(({ file, summary }): SavedFileSummary[] => {
    const content = contents.get(file);
    return content === undefined ? [] : [{ file, summary, contentHash: fileContentHash(content) }];
  });
  const replaced = new Set(described.map((s) => s.file));
  const isDeleted = (file: string) => contents.has(file) && contents.get(file) === undefined;
  const { files } = await store.readFileSummaries();
  const kept = files.filter((s) => !replaced.has(s.file) && !isDeleted(s.file));
  await store.writeFileSummaries({ files: [...kept, ...described].slice(-MAX_SAVED_FILE_SUMMARIES) });
}

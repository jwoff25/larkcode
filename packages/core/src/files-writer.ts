import type { ModelProvider } from "@larkcode/providers";
import { modelName, narrate } from "./activity.js";
import type { CheckWorktree } from "./checks.js";
import { ChunkLoop, canLoop, type FilesPrompt, rememberToolsRefused } from "./chunk-loop.js";
import { currentFileReader, type FilesReply, runFilesRole, type WithWholeFiles } from "./file-edits.js";
import type { FileContent, GitHelper } from "./git.js";
import { LoopSpending } from "./loop-spending.js";
import type { ProjectExplorer } from "./project-tools.js";

/** What a `FilesWriter` needs besides its prompt. */
export interface FilesWriterContext {
  provider: ModelProvider;
  git: GitHelper;
  /** The commit the files apply to. */
  baseSha: string;
  /** Runs the checks a looping model asks for; give it `rememberingRuns` so the caller's own check isn't a second run. */
  worktree: Pick<CheckWorktree, "run" | "commandFor">;
  /** Lets a model that answers in one reply look at the project first. */
  explorer?: ProjectExplorer;
  /** Whether a model that can may work in a loop. Default true. */
  loop?: boolean;
  /** What the chunk has cost step by step so far; shared by everything that writes one chunk. Unset: starts at 0. */
  spending?: LoopSpending;
  /** Called before a looping model's checks run. */
  onChecking: () => void;
  signal?: AbortSignal;
}

/** An earlier attempt and what was wrong with it. */
interface Problems {
  previous: { files: readonly FileContent[] };
  issues: readonly string[];
}

/**
 * Has a model write a chunk's files, in the way that suits it. A model whose API takes tools works in a loop (see
 * `ChunkLoop`), and every later call goes on with the same conversation. Any other model, and one that turns out not
 * to manage the loop, answers in one reply, after a look at the project (see `runFilesRole`). So does a model whose
 * loop has used too many tokens (see `LoopSpending`), without the look, which would cost several requests more.
 */
export class FilesWriter<TInput extends { problems?: Problems }, TOutput extends FilesReply> {
  private loop: ChunkLoop<TInput, TOutput> | undefined;
  private canLoop: boolean;
  private readonly spending: LoopSpending;

  constructor(
    private readonly prompt: FilesPrompt<TInput, TOutput>,
    private readonly context: FilesWriterContext,
  ) {
    this.canLoop = context.loop !== false && canLoop(context.provider);
    this.spending = context.spending ?? new LoopSpending(context.provider);
  }

  /**
   * Whether a failure is worth a separate diagnosis before the fix. Not in a loop, where the model diagnoses it itself,
   * nor for a chunk that has used up its tokens. May change after a `write`.
   */
  get needsDiagnosis(): boolean {
    return !this.canLoop && !this.spending.isSpent;
  }

  /**
   * The files for `input`, whole. With `input.problems`, the attempt before corrected: a file it leaves out stays as
   * it was in that attempt.
   * @throws LarkCodeError when the model fails or never gives a usable answer.
   */
  async write(input: TInput): Promise<WithWholeFiles<TOutput>> {
    const { provider, git, baseSha, explorer, signal } = this.context;
    let wasRefused = false;
    if (this.canLoop && this.spending.isSpent) {
      this.spending.tell();
      this.canLoop = false;
    }
    if (this.canLoop) {
      const context = { ...this.context, spending: this.spending };
      this.loop ??= new ChunkLoop(this.prompt, input, context, input.problems?.previous.files);
      const outcome = await this.loop.work(input.problems?.issues);
      if (outcome.ok) return outcome.value;
      this.canLoop = false;
      if (outcome.reason === "spent") return this.finishFrom(outcome.files, input);
      wasRefused = outcome.reason === "refused";
      const why = wasRefused
        ? `${modelName(provider.id)} doesn't take tools here`
        : `${modelName(provider.id)} isn't getting anywhere working step by step`;
      narrate(`${why}, so I'm asking it for the whole chunk in one answer instead.`);
    }
    const answer = await runFilesRole(provider, this.prompt, input, {
      signal,
      explorer: this.spending.isSpent ? undefined : explorer,
      readCurrent: currentFileReader(git, baseSha, input.problems?.previous.files),
    });
    // Only now is it clear that the tools were refused, and not the key, the credit or something else in the request.
    if (wasRefused) rememberToolsRefused(provider);
    return answer;
  }

  /** Asks in one reply for what is still missing from a chunk whose loop stopped half way, with `files` done. */
  private async finishFrom(files: readonly FileContent[], input: TInput): Promise<WithWholeFiles<TOutput>> {
    if (files.length === 0) return this.write(input);
    const issues = [...(input.problems?.issues ?? []), UNFINISHED_ISSUE];
    const problems = { previous: { ...input.problems?.previous, files }, issues };
    const answer = await this.write({ ...input, problems });
    const resent = new Set(answer.files.map((file) => file.path));
    return { ...answer, files: [...answer.files, ...files.filter((file) => !resent.has(file.path))] };
  }
}

const UNFINISHED_ISSUE =
  "You were stopped before you said the chunk was complete. Compare the files above with everything the chunk asks " +
  "for, and add what is still missing.";

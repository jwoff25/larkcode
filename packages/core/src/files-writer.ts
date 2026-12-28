import type { ModelProvider } from "@larkcode/providers";
import { modelName, narrate } from "./activity.js";
import type { CheckWorktree } from "./checks.js";
import { ChunkLoop, canLoop, type FilesPrompt, rememberToolsRefused } from "./chunk-loop.js";
import { currentFileReader, type FilesReply, runFilesRole, type WithWholeFiles } from "./file-edits.js";
import type { FileContent, GitHelper } from "./git.js";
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
 * to manage the loop, answers in one reply, after a look at the project (see `runFilesRole`).
 */
export class FilesWriter<TInput extends { problems?: Problems }, TOutput extends FilesReply> {
  private loop: ChunkLoop<TInput, TOutput> | undefined;
  private canLoop: boolean;

  constructor(
    private readonly prompt: FilesPrompt<TInput, TOutput>,
    private readonly context: FilesWriterContext,
  ) {
    this.canLoop = context.loop !== false && canLoop(context.provider);
  }

  /** Whether the model works in a loop, where it diagnoses failures itself. May change after a `write`. */
  get isLooping(): boolean {
    return this.canLoop;
  }

  /**
   * The files for `input`, whole. With `input.problems`, the attempt before corrected: a file it leaves out stays as
   * it was in that attempt.
   * @throws LarkCodeError when the model fails or never gives a usable answer.
   */
  async write(input: TInput): Promise<WithWholeFiles<TOutput>> {
    const { provider, git, baseSha, explorer, signal } = this.context;
    let wasRefused = false;
    if (this.canLoop) {
      this.loop ??= new ChunkLoop(this.prompt, input, this.context, input.problems?.previous.files);
      const outcome = await this.loop.work(input.problems?.issues);
      if (outcome.ok) return outcome.value;
      this.canLoop = false;
      wasRefused = outcome.reason === "refused";
      const why = wasRefused
        ? `${modelName(provider.id)} doesn't take tools here`
        : `${modelName(provider.id)} isn't getting anywhere working step by step`;
      narrate(`${why}, so I'm asking it for the whole chunk in one answer instead.`);
    }
    const answer = await runFilesRole(provider, this.prompt, input, {
      signal,
      explorer,
      readCurrent: currentFileReader(git, baseSha, input.problems?.previous.files),
    });
    // Only now is it clear that the tools were refused, and not the key, the credit or something else in the request.
    if (wasRefused) rememberToolsRefused(provider);
    return answer;
  }
}

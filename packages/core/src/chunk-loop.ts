import { t } from "@larkcode/i18n";
import {
  estimateRequestTokens,
  type Message,
  type ModelProvider,
  ProviderRequestError,
  parseLeniently,
  type TextResponse,
  type ToolCall,
  type ToolDefinition,
  type ToolResult,
  withNote,
  withoutThinking,
  withPerCallText,
  withResultNote,
} from "@larkcode/providers";
import { z } from "zod";
import { modelName, narrate, reportActivity, reportingCalls, uniqueActivityKey } from "./activity.js";
import {
  type CheckStep,
  type CheckWorktree,
  compareWithBase,
  describeFailure,
  isDependencyManifest,
  SINGLE_COMMAND_TIMEOUT_MS,
  smokeSteps,
} from "./checks.js";
import { promptAllowance, promptRoom, windowScale } from "./context-window.js";
import { type LatestVersionLookup, outdatedAddedDependencies, outdatedDependencyIssue } from "./dependency-versions.js";
import { hideIfEnvFile } from "./env-files.js";
import { WritablePathSchema } from "./file-content.js";
import {
  applyFittingEdits,
  type ChangedFiles,
  FileEditSchema,
  type FilesReply,
  type WithWholeFiles,
} from "./file-edits.js";
import type { GitHelper } from "./git.js";
import type { HeldBackPart } from "./lean-start.js";
import type { LoopSpending } from "./loop-spending.js";
import { commitSource, ProjectExplorer, type ProjectToolCall } from "./project-tools.js";
import { fitInput } from "./prompt-fit.js";
import { type RolePrompt, roleFailure } from "./role-call.js";
import { type SingleTestRun, type SingleTestRunner, singleTestRunner } from "./single-test.js";
import { sourceFormatter } from "./source-format.js";

/** The smallest context window a loop makes sense in: every look and check it makes stays in the conversation. */
export const MIN_LOOP_CONTEXT = 32_000;

/** The most requests one stretch of the loop may take: until the model first finishes, or after each set of problems. */
export const MAX_LOOP_TURNS = 40;

/** The most times the model may run the checks in one stretch. Each run can take minutes. */
export const MAX_LOOP_CHECKS = 8;

/** The most times it may run a single test file in one stretch. */
const MAX_LOOP_TESTS = 10;

/** How many replies in a row may get nowhere (no tool called, or only calls that failed) before LarkCode steps in. */
const MAX_WASTED_TURNS = 4;

/** How much of the prompt's room the conversation may fill before older tool output is cleared from it. */
const FULL_SHARE = 0.75;

/** How many of the latest tool results are kept whole when older ones are cleared. */
const KEPT_RESULTS = 6;

/** Tool output shorter than this isn't worth clearing. */
const MIN_CLEARED_CHARS = 400;

const CLEARED_OUTPUT = "(Cleared to make room. Call the tool again if you still need it.)";

/** Where a loop's rules differ from a one-reply prompt's, for prompts that serve both. */
export interface FileChangeRules {
  /** How the model changes a file, as one rule. */
  change: string;
  /** What it does when there is nothing to change, as the end of a sentence. */
  nothingToDo: string;
}

export const LOOP_FILE_RULES: FileChangeRules = {
  change:
    "Change files with the tools: `edit_file` for a file that exists (small edits, each `find` copied exactly from " +
    "the file, without line numbers, and appearing only once in it), `write_file` for a new file or one that " +
    "changes almost entirely, `delete_file` for one the chunk replaces or no longer needs (never leave an empty stub). " +
    "Read a file you haven't seen before you change it.",
  nothingToDo: "change nothing and call `finish`",
};

/** How a loop works, for the end of a prompt's instructions. */
export const LOOP_GUIDE =
  "You work with tools, in as many steps as the work needs. Start with what you don't know: search for the code yours " +
  "builds on and read it. Then make the changes, call `run_checks` in the same reply as the last of them, read what " +
  "fails, fix the cause, and check again until everything passes. Call several tools at once when they don't depend on each other. The calls " +
  "of one reply run in the order you give them, so a check sees the changes before it. You work on a copy: the " +
  "user sees nothing until you finish. Where the text above talks about returning files, change them with the tools " +
  "instead. Before a step that decides something, say in a sentence what you found or what you are about to do; the " +
  "user reads it as you work. When the chunk is complete and the checks pass, call `finish`.";

/** A prompt that asks for changes to files, which a model can answer in one reply or work on in a loop. */
export interface FilesPrompt<TInput, TOutput extends FilesReply> extends RolePrompt<TInput, TOutput> {
  loop: {
    /** The instructions when the model works in a loop. */
    system: string;
    /** What the model gives when it finishes: the reply's fields other than its files. */
    finish: z.ZodType<Omit<TOutput, "files">>;
    /** Why the model may not change `path`, or undefined when it may. */
    pathProblem(path: string): string | undefined;
    /** Why the model may not delete `path`, although it may change it. Unset: it may. */
    deleteProblem?(path: string): string | undefined;
    /** Whether `path` is one the work is about, not one it may only touch to fit its own changes in. Unset: all are. */
    isOwnFile?(path: string): boolean;
    /** Makes the input of a loop's first request shorter. Unset: a loop starts with all of it, as one reply does. */
    start?(input: TInput): LoopStart<TInput>;
    /**
     * Whether the loop is spared what loses it the provider's prompt cache: LarkCode's words go into the last tool
     * result, not a new user message, and a model that says it is done after its checks passed isn't asked for `finish`.
     */
    isFrugal?: boolean;
  };
}

/** A loop's shortened first input. */
export interface LoopStart<TInput> {
  input: TInput;
  /** What `input` leaves out, which the model can read with `read_design`. */
  heldBack: readonly HeldBackPart[];
  /** Built-in skills the work can do without (see `TextRequest.omitSkills`). */
  omitSkills: readonly string[];
}

/** What a loop needs besides its prompt. */
export interface ChunkLoopContext {
  provider: ModelProvider;
  git: GitHelper;
  /** The commit the changes apply to. */
  baseSha: string;
  worktree: Pick<CheckWorktree, "run" | "commandFor" | "runCommandAt">;
  /** What the chunk has cost so far; once it is spent, the model gets one more request to finish. */
  spending: LoopSpending;
  /** Looks up packages' current versions; unset, none are. */
  latestVersion?: LatestVersionLookup;
  /** Called before the model's checks run. */
  onChecking: () => void;
  signal?: AbortSignal;
}

/**
 * How a stretch of a loop ended: with the files it changed, or the reason it can't go on this way. `stuck` and `spent`
 * come with what is done of the unfinished chunk.
 */
export type LoopOutcome<TOutput extends FilesReply> =
  | { ok: true; value: WithWholeFiles<TOutput> }
  | { ok: false; reason: "refused" }
  | { ok: false; reason: "stuck" | "spent"; done: ChangedFiles };

const ReadFileSchema = z.strictObject({
  path: z.string().describe("The file, relative to the project"),
  start_line: z.int().min(1).nullish().describe("The first line to read; leave out for the whole file"),
  end_line: z.int().min(1).nullish().describe("The last line to read"),
  before: z.boolean().nullish().describe("True to read it as it was before the chunk, such as to put something back"),
});
const SearchSchema = z.strictObject({
  pattern: z.string().min(1).describe("An extended regular expression, matched ignoring case"),
  path: z.string().nullish().describe("The folder or file to search; leave out for the whole project"),
});
const ListFilesSchema = z.strictObject({
  path: z.string().nullish().describe("The folder to list; leave out for the project's top"),
});
const EditFileSchema = z.strictObject({
  path: WritablePathSchema,
  edits: z.array(FileEditSchema).min(1).describe("Applied in order; `find` must appear exactly once in the file"),
});
const WriteFileSchema = z.strictObject({ path: WritablePathSchema, content: z.string() });
const DeleteFileSchema = z.strictObject({ path: WritablePathSchema });
const ReadDesignSchema = z.strictObject({
  part: z.string().describe("The part's name, as the list of parts gives it"),
});
const RunChecksSchema = z.strictObject({});
const RunTestSchema = z.strictObject({
  path: WritablePathSchema.describe("The test file, named and placed as the project's test runner expects"),
  content: z.string().nullish().describe("A throwaway test; leave out to run a test file that exists"),
  before: z.boolean().nullish().describe("True to run it on the project as it was before your changes"),
});

const WORK_TOOLS: readonly ToolDefinition[] = [
  { name: "read_file", description: "Returns a file's text with line numbers.", input: ReadFileSchema },
  { name: "search", description: "Finds the lines that match a pattern, with their files.", input: SearchSchema },
  { name: "list_files", description: "Lists a folder's files and folders.", input: ListFilesSchema },
  {
    name: "edit_file",
    description:
      "Changes parts of a file that exists. An edit that doesn't fit the file is reported; the others are made.",
    input: EditFileSchema,
  },
  {
    name: "write_file",
    description: "Creates a file, or replaces all of one, with `content`.",
    input: WriteFileSchema,
  },
  {
    name: "delete_file",
    description: "Deletes a file the chunk replaces or no longer needs.",
    input: DeleteFileSchema,
  },
  {
    name: "run_checks",
    description:
      "Installs dependencies if they changed, then runs the project's build and tests on your changes and returns " +
      "what fails. Run it once a set of changes belongs together, not after every edit.",
    input: RunChecksSchema,
  },
];

const RUN_TEST_TOOL: ToolDefinition = {
  name: "run_test",
  description:
    "Runs one test file on your changes and returns its output, much sooner than run_checks. With `content` it is a " +
    "throwaway test: it is run and forgotten, and never part of the chunk. It only tries code: it never installs " +
    "packages or writes outside the project's copy it runs in. Lockfiles are updated by run_checks.",
  input: RunTestSchema,
};

/** What a run of one test says, before where it ran. */
const TEST_RESULTS: Record<SingleTestRun["result"], string> = {
  passes: "It passes",
  fails: "It fails",
  broken: "The test itself can't run",
  "timed-out":
    `It was stopped after ${SINGLE_COMMAND_TIMEOUT_MS / 1000} seconds without coming to an end, the most one test may ` +
    "take. That is not a failure and shows nothing about the code, and the same test again will end the same way: try " +
    "something much smaller, without starting a server or a browser, or do without. It ran",
};

/** When to run something small, for a loop that has `run_test`. */
const RUN_TEST_GUIDE =
  "Where you aren't sure what code does, run it with `run_test` rather than work it out in your thoughts. Use it to " +
  "see a bug fail before you fix it, and, when you replace code, to run one test with unusual input on the project " +
  "from before (`before`) and then on yours: every difference must be one the chunk asks for. New code needs no " +
  "throwaway tests: write the project's own, and run the checks.";

/**
 * How many steps a model that was stopped at its thinking limit takes without thinking, or until it runs something.
 * Free to think again right away, it thought up to the limit once more after half of its stops, for one small edit each.
 */
const MAX_ACTING_STEPS = 4;

const READ_DESIGN_TOOL: ToolDefinition = {
  name: "read_design",
  description: "Returns a part of the approved designs that the request names but leaves out, in full.",
  input: ReadDesignSchema,
};

/** Models whose API turned tools down since LarkCode started, so each isn't asked again for every chunk. */
const withoutTools = new Set<string>();

/** Remembers that `provider`'s API turned a loop down but answered the same request without tools. */
export function rememberToolsRefused(provider: ModelProvider): void {
  withoutTools.add(provider.id);
}

/** Whether `provider`'s model can be given a loop: its API takes tools, and its context window has room for one. */
export function canLoop(provider: ModelProvider): boolean {
  const { toolCalls, maxContext } = provider.capabilities;
  return toolCalls === true && maxContext >= MIN_LOOP_CONTEXT && !withoutTools.has(provider.id);
}

/**
 * One chunk being written by a model that works in a loop: it looks at the project, changes files, runs the checks and
 * goes on until it says it is done. Its changes live in memory and in git objects, never in the user's folder. When
 * LarkCode then finds problems, `work` picks up the same conversation, so the model still knows what it read and tried.
 */
export class ChunkLoop<TInput, TOutput extends FilesReply> {
  private readonly messages: Message[] = [];
  /** The results of the latest calls, sent with whatever is said to the model next. */
  private pending: ToolResult[] = [];
  /** The files changed so far, whole; undefined for one that is deleted. */
  private readonly changed: Map<string, string | undefined>;
  /** Packages the model has been told are old, and files it has been told aren't the chunk's: once is enough. */
  private readonly toldAbout = new Set<string>();
  /** The commit that holds `changed`, until the next change. */
  private commit: string | undefined;
  /** The last commit whose checks passed when the model ran them. */
  private passedCommit: string | undefined;
  private tools: readonly ToolDefinition[];
  /** Runs one test file; undefined when the project has no way to, or the loop isn't given it. */
  private runSingleTest: SingleTestRunner | undefined;
  /** The size of the last request as the API counted it, over LarkCode's estimate, which can't see the thinking. */
  private uncountedTokens = 0;
  private hasAnswered = false;
  /** The calls made since the files last changed, to notice a model going round in circles. */
  private readonly repeats = new Map<string, number>();
  private checksLeft = 0;
  private testsLeft = 0;
  private hasTriedEmptyFinish = false;
  private hasRunAnything = false;
  private hasClaimedWithoutRunning = false;
  /** The files as they were handed to the model, for a fix that turns out to need no change. */
  private readonly given: ChangedFiles;
  private readonly start: LoopStart<TInput>;

  /**
   * @param input the prompt's input for the first request.
   * @param previous files an earlier attempt already changed, which `input` tells the model about.
   */
  constructor(
    private readonly prompt: FilesPrompt<TInput, TOutput>,
    input: TInput,
    private readonly context: ChunkLoopContext,
    previous: ChangedFiles = { files: [] },
  ) {
    this.given = previous;
    this.changed = new Map([
      ...previous.files.map((file) => [file.path, file.content] as const),
      ...(previous.deleted ?? []).map((path) => [path, undefined] as const),
    ]);
    this.start = prompt.loop.start?.(input) ?? { input, heldBack: [], omitSkills: [] };
    this.tools = [
      ...WORK_TOOLS,
      ...(this.start.heldBack.length === 0 ? [] : [READ_DESIGN_TOOL]),
      { name: "finish", description: "Ends your work on the chunk and hands it over.", input: prompt.loop.finish },
    ];
  }

  /** Whether the files as the conversation left them are exactly those of `attempt`. */
  holds(attempt: ChangedFiles): boolean {
    const deleted = attempt.deleted ?? [];
    return (
      this.changed.size === attempt.files.length + deleted.length &&
      attempt.files.every(({ path, content }) => this.changed.get(path) === content) &&
      deleted.every((path) => this.changed.has(path) && this.changed.get(path) === undefined)
    );
  }

  /**
   * Has the model work until it finishes. `problems` are what LarkCode found wrong with what it handed over last;
   * leave them out the first time.
   * @throws LarkCodeError when a model call fails for a reason other than the tools.
   */
  async work(problems?: readonly string[]): Promise<LoopOutcome<TOutput>> {
    this.checksLeft = MAX_LOOP_CHECKS;
    this.testsLeft = MAX_LOOP_TESTS;
    if (this.messages.length === 0) await this.begin();
    else if (problems) this.say(problemsText(problems));
    const { spending } = this.context;
    let wasted = 0;
    let shouldThink = true;
    /** Steps left without thinking, for a model that already thought up to the limit and now carries that out. */
    let stepsToAct = 0;
    let isLastRequest = false;
    let loneLookups = 0;
    /** Whether the last reply only changed files, and whether the model was told that it could have checked too. */
    let hasOnlyChanged = false;
    let isToldToCheckAtOnce = false;
    for (let turn = 1; turn <= MAX_LOOP_TURNS && wasted < MAX_WASTED_TURNS; turn++) {
      if (!(await this.makeRoom())) break;
      const reply = await this.ask(shouldThink);
      // An API that took the tools before turns down something else, such as a conversation that got too long.
      if (reply === "refused") {
        return this.hasAnswered
          ? { ok: false, reason: "stuck", done: this.changes() }
          : { ok: false, reason: "refused" };
      }
      this.hasAnswered = true;
      const { inputTokens = 0 } = reply.usage;
      // More than the window holds can't be the size of one prompt: some servers add up several.
      if (inputTokens <= this.context.provider.capabilities.maxContext) {
        this.uncountedTokens = Math.max(0, inputTokens - this.estimatedSize());
      }
      spending.add(reply.usage, reply.stopped);
      const wasCutOff = reply.finishReason === "length";
      if (reply.stopped) stepsToAct = MAX_ACTING_STEPS;
      const text = withoutThinking(reply.text).trim();
      const calls = reply.toolCalls ?? [];
      // What a check or a test says is new, and worth thinking about.
      if (calls.some(({ name }) => name === "run_checks" || name === "run_test")) stepsToAct = 0;
      shouldThink = !wasCutOff && stepsToAct === 0;
      stepsToAct = Math.max(0, stepsToAct - 1);
      if (calls.length === 0) {
        const unsaid = this.unsaidFinish();
        if (unsaid !== undefined && !wasCutOff && text !== "") {
          // Left out of the conversation, which then still ends in tool results that a review's problems can go into.
          tellUser(text);
          return { ok: true, value: this.result(unsaid) };
        }
        if (isLastRequest) return { ok: false, reason: "spent", done: this.changes() };
        wasted += 1;
        // An empty assistant turn is refused by some APIs.
        this.messages.push({ role: "assistant", content: wasCutOff || text === "" ? "(no tool called)" : text });
        this.say(wasCutOff ? CUT_OFF_NOTE : NO_TOOL_NOTE);
        continue;
      }
      this.messages.push({ role: "assistant", content: text, toolCalls: calls, turn: reply.turn });
      tellUser(text);
      const { finished, isWasted } = await this.runCalls(calls);
      if (finished) {
        await this.formatChanges();
        return { ok: true, value: this.result(finished) };
      }
      if (isLastRequest) return { ok: false, reason: "spent", done: this.changes() };
      if (spending.isSpent) {
        spending.tell();
        isLastRequest = true;
        this.say(LAST_REQUEST_NOTE);
        continue;
      }
      loneLookups = calls.length === 1 && LOOKING_TOOLS.has(calls[0]?.name ?? "") ? loneLookups + 1 : 0;
      const isLoneCheck = hasOnlyChanged && calls.length === 1 && calls[0]?.name === "run_checks";
      hasOnlyChanged = calls.every(({ name }) => CHANGING_TOOLS.has(name));
      if (wasCutOff) this.say(CUT_OFF_NOTE);
      else if (turn === MAX_LOOP_TURNS - LAST_CALL_TURNS) this.say(LAST_CALL_NOTE);
      else if (isLoneCheck && !isToldToCheckAtOnce) {
        isToldToCheckAtOnce = true;
        this.say(LONE_CHECK_NOTE);
      }
      // Once for each run of them: a model that has to follow one thing to the next can't do otherwise.
      else this.say(loneLookups === LONE_LOOKUPS ? LONE_LOOKUPS_NOTE : "");
      wasted = isWasted ? wasted + 1 : 0;
    }
    // Out of turns, or it stopped calling tools: what it has done may still be the whole chunk, which the checks tell.
    const unsaid = this.prompt.loop.finish.safeParse({});
    if (this.changed.size > 0 && unsaid.success) return { ok: true, value: this.result(unsaid.data) };
    return { ok: false, reason: "stuck", done: this.changes() };
  }

  private async begin(): Promise<void> {
    const { provider, signal, git, worktree, baseSha } = this.context;
    if (this.prompt.loop.isFrugal) this.runSingleTest = await singleTestRunner(git, worktree, baseSha);
    if (this.runSingleTest !== undefined) this.tools = [RUN_TEST_TOOL, ...this.tools];
    const { lookups } = await promptAllowance(provider);
    const input = await fitInput(provider, this.prompt, this.start.input, { lookupTokens: lookups, signal });
    this.messages.push(...withPerCallText(this.prompt.render(input), "Start working on it now, with the tools."));
  }

  /** What `finish` would say for a model that stopped calling tools once its checks passed, in a frugal loop. */
  private unsaidFinish(): Omit<TOutput, "files"> | undefined {
    const isDone = this.commit !== undefined && this.commit === this.passedCommit;
    return this.prompt.loop.isFrugal && isDone ? this.prompt.loop.finish.safeParse({}).data : undefined;
  }

  /** Adds a user message with the pending tool results and `text`. */
  private say(text: string): void {
    const { isFrugal } = this.prompt.loop;
    if (isFrugal && this.pending.length > 0 && text !== "") {
      this.messages.push({ role: "user", content: "", toolResults: withResultNote(this.pending, text) });
    } else if (isFrugal && this.pending.length === 0 && this.messages.at(-1)?.role === "user") {
      this.messages.push(...withNote(this.messages.splice(0), text));
    } else {
      this.messages.push({ role: "user", content: text, toolResults: this.pending });
    }
    this.pending = [];
  }

  /** The model's next reply. A model that goes silent or breaks off is asked once more, as its work so far would be lost. */
  private async ask(shouldThink: boolean, isRetry = false): Promise<TextResponse | "refused"> {
    const { provider, signal } = this.context;
    const { role } = this.prompt;
    try {
      return await reportingCalls(provider, role).generateText({
        system: this.system(),
        messages: this.messages,
        tools: this.tools,
        signal,
        ...(this.start.omitSkills.length === 0 ? {} : { omitSkills: this.start.omitSkills }),
        ...(shouldThink ? {} : { thinking: false as const }),
        ...(this.prompt.loop.isFrugal ? { keepsCache: true } : {}),
      });
    } catch (err) {
      if (err instanceof ProviderRequestError && err.isRefused) return "refused";
      const mayPass = err instanceof ProviderRequestError && (err.hasStalled || err.hasBrokenOff);
      if (!mayPass || isRetry || signal?.aborted) throw roleFailure(role, err);
      narrate(t`${modelName(provider.id)} stopped answering, so I'm asking it again.`);
      return this.ask(shouldThink, true);
    }
  }

  private system(): string {
    const { thinksFreely } = this.context.provider.capabilities;
    return `${this.prompt.loop.system}\n\n${LOOP_GUIDE}${this.runSingleTest ? `\n\n${RUN_TEST_GUIDE}` : ""}${thinksFreely ? "" : `\n\n${BRISK_STEPS_RULE}`}`;
  }

  /** Runs one reply's calls in order. `finished` holds what the model said on finishing, when it did. */
  private async runCalls(
    calls: readonly ToolCall[],
  ): Promise<{ finished?: Omit<TOutput, "files">; isWasted: boolean }> {
    let finished: Omit<TOutput, "files"> | undefined;
    let failures = 0;
    let hasFailedEdit = false;
    for (const call of calls) {
      let result: CallResult;
      if (call.name === "finish") {
        const end = this.finish(call, failures);
        if ("value" in end) finished = end.value;
        result = end;
      } else if (call.name === "run_checks" && hasFailedEdit) {
        result = failed("Not run: a change in this reply failed. Make it first, then check.");
      } else {
        result = await this.runCall(call);
      }
      if (result.isError) failures += 1;
      hasFailedEdit ||= result.isError === true && CHANGING_TOOLS.has(call.name);
      this.pending.push({ id: call.id, name: call.name, ...pickResult(result) });
    }
    return { finished, isWasted: failures === calls.length };
  }

  private finish(call: ToolCall, failures: number): CallResult & { value?: Omit<TOutput, "files"> } {
    const parsed = parseLeniently(this.prompt.loop.finish, call.input);
    if (call.problem !== undefined || !parsed.success) return invalidCall(call, parsed.error);
    if (failures > 0) return failed("Not finished: another call in this reply failed. Deal with that first.");
    if (parsed.data.notTheCode !== undefined) {
      const refusal = this.notTheCodeRefusal();
      if (refusal !== undefined) return failed(refusal);
    } else if (this.changed.size === 0 && !this.hasTriedEmptyFinish) {
      this.hasTriedEmptyFinish = true;
      return failed(
        "You haven't changed any file. If you looked and the project already does everything the chunk asks, call " +
          "finish again. Otherwise make the changes first.",
      );
    }
    return { output: "Handed over.", value: parsed.data };
  }

  /** Why the model can't say that the code isn't at fault, or undefined when it can. */
  private notTheCodeRefusal(): string | undefined {
    if (!this.holds(this.given)) {
      return "You changed files, so leave out `notTheCode`. If the code was right as it was, put it back first.";
    }
    if (this.hasRunAnything || this.hasClaimedWithoutRunning) return undefined;
    this.hasClaimedWithoutRunning = true;
    return (
      "You haven't run anything that shows the code works. Try to make the problem happen first, with a test or the " +
      "checks. If nothing here can show it, call finish again and say so in `notTheCode`."
    );
  }

  /** Runs one tool. A call that can't be run comes back as an error for the model to correct. */
  private async runCall(call: ToolCall): Promise<CallResult> {
    if (call.problem !== undefined) return invalidCall(call);
    const key = `${call.name} ${JSON.stringify(call.input)}`;
    const times = (this.repeats.get(key) ?? 0) + 1;
    this.repeats.set(key, times);
    if (times > MAX_REPEATS) {
      return failed("You have made this exact call several times and nothing has changed since. Try something else.");
    }
    switch (call.name) {
      case "read_file":
        return this.withInput(call, ReadFileSchema, ({ path, start_line, end_line, before }) => {
          const lines = { startLine: start_line ?? (end_line ? 1 : 0), endLine: end_line ?? 0 };
          const activity = t`Reading \`${path}\`${before ? t` as it was before` : ""}`;
          return this.look({ tool: "read", path, pattern: "", ...lines }, activity, before === true);
        });
      case "search":
        return this.withInput(call, SearchSchema, ({ pattern, path }) =>
          this.look(
            { tool: "search", path: path ?? "", pattern, startLine: 0, endLine: 0 },
            t`Searching for \`${pattern}\``,
          ),
        );
      case "list_files":
        return this.withInput(call, ListFilesSchema, ({ path }) =>
          this.look(
            { tool: "list", path: path ?? "", pattern: "", startLine: 0, endLine: 0 },
            t`Listing ${path ? `\`${path}\`` : t`the project`}`,
          ),
        );
      case "edit_file":
        return this.withInput(call, EditFileSchema, async ({ path, edits }) => {
          const current = await this.currentFile(path);
          if (current === undefined) return failed(`${path} doesn't exist. Create it with write_file.`);
          const { content, applied, problems } = applyFittingEdits(current, edits);
          const done = applied === 0 ? undefined : await this.change(path, content, t`Editing \`${path}\``);
          if (done?.isError || (done && problems.length === 0)) return done;
          const made = applied === 0 ? "Nothing changed" : `${applied} of ${edits.length} edits are made`;
          return failed(
            `${made}; ${problems.join("; ")}. Read that part of the file again, copy \`find\` exactly, and send ` +
              `only what is missing.${done ? `\n${done.output}` : ""}`,
          );
        });
      case "write_file":
        return this.withInput(call, WriteFileSchema, ({ path, content }) => this.write(path, content));
      case "delete_file":
        return this.withInput(call, DeleteFileSchema, ({ path }) => this.delete(path));
      case "read_design":
        return this.withInput(call, ReadDesignSchema, ({ part }) => this.readDesign(part));
      case "run_test":
        return this.withInput(call, RunTestSchema, (input) => this.runTest(input));
      case "run_checks":
        return this.withInput(call, RunChecksSchema, () => this.runChecks());
      default:
        return failed(`There is no tool called ${call.name}.`);
    }
  }

  private async withInput<T>(
    call: ToolCall,
    schema: z.ZodType<T>,
    run: (input: T) => Promise<CallResult> | CallResult,
  ): Promise<CallResult> {
    const parsed = parseLeniently(schema, call.input);
    return parsed.success ? run(parsed.data) : invalidCall(call, parsed.error);
  }

  private async look(call: ProjectToolCall, activity: string, before = false): Promise<CallResult> {
    report(activity);
    const { git, provider, baseSha } = this.context;
    const sha = before ? baseSha : await this.currentCommit();
    const explorer = new ProjectExplorer(commitSource(git, sha, await git.listFilesAt(sha)), { isComplete: false });
    const { lookups } = await promptAllowance(provider);
    explorer.limitOutput(lookups, windowScale(provider));
    return { output: await explorer.run(call) };
  }

  private readDesign(name: string): CallResult {
    const { heldBack } = this.start;
    const part = heldBack.find((held) => held.name.toLowerCase() === name.trim().toLowerCase());
    if (part === undefined) {
      return failed(`There is no part called ${name}. These are the parts: ${heldBack.map((p) => p.name).join("; ")}.`);
    }
    report(t`Reading the design (${part.name})`);
    return { output: part.text };
  }

  private async change(path: string, content: string, activity: string, note = ""): Promise<CallResult> {
    const problem = this.prompt.loop.pathProblem(path);
    if (problem !== undefined) return failed(problem);
    report(activity);
    this.set(path, content);
    const notes = [note, this.scopeNote(path), await this.versionNote(path, content)].filter((text) => text !== "");
    return { output: [`Done: ${path} now has ${content.split("\n").length} lines.`, ...notes].join("\n") };
  }

  /** `write_file`: refused for a file that is only the chunk's to fit in with, since it would be rewritten whole. */
  private async write(path: string, content: string): Promise<CallResult> {
    const current = await this.currentFile(path);
    const isOwn = this.prompt.loop.isOwnFile?.(path) ?? true;
    if (current !== undefined && !isOwn && this.prompt.loop.pathProblem(path) === undefined) {
      return failed(`${path} isn't one of the chunk's files, so change only the lines it needs, with edit_file.`);
    }
    const note = current !== undefined && isMostlyTheSame(current, content) ? REWRITE_NOTE : "";
    return this.change(path, content, t`Writing \`${path}\``, note);
  }

  private async delete(path: string): Promise<CallResult> {
    const { git, baseSha } = this.context;
    const { pathProblem, deleteProblem } = this.prompt.loop;
    if ((await this.currentFile(path)) === undefined) return failed(`${path} doesn't exist.`);
    const isInBase = (await git.tryShowFile(baseSha, path)) !== undefined;
    // A file this chunk made is always its own to take back.
    const problem = isInBase ? (pathProblem(path) ?? deleteProblem?.(path)) : undefined;
    if (problem !== undefined) return failed(problem);
    report(t`Deleting \`${path}\``);
    this.set(path, undefined);
    if (!isInBase) this.changed.delete(path);
    return { output: `Done: ${path} is deleted. Anything that still imports it has to change too.` };
  }

  private set(path: string, content: string | undefined): void {
    this.changed.set(path, content);
    this.commit = undefined;
    this.repeats.clear();
  }

  /** Says, the first time, that a file isn't the chunk's own; "" when it is. */
  private scopeNote(path: string): string {
    if (this.prompt.loop.isOwnFile?.(path) !== false || !this.isNews(path)) return "";
    return (
      `${path} isn't one of the chunk's files. Keep only what the chunk's own code needs there, and leave any other ` +
      "problem you see in it for the user."
    );
  }

  /** Says which packages a manifest now adds at an old major version, each once; "" when none. */
  private async versionNote(path: string, content: string): Promise<string> {
    const { git, baseSha, latestVersion } = this.context;
    if (latestVersion === undefined || !isDependencyManifest(path)) return "";
    const before = await git.tryShowFile(baseSha, path);
    const outdated = (await outdatedAddedDependencies([{ path, before, after: content }], latestVersion)).filter(
      (dep) => this.isNews(`${dep.registry}:${dep.name}`),
    );
    return outdated.length === 0 ? "" : outdatedDependencyIssue(outdated);
  }

  private isNews(topic: string): boolean {
    if (this.toldAbout.has(topic)) return false;
    this.toldAbout.add(topic);
    return true;
  }

  private async runTest({ path, content, before }: z.infer<typeof RunTestSchema>): Promise<CallResult> {
    if (this.runSingleTest === undefined)
      return failed("This project's tests can't be run one by one. Use run_checks.");
    if (this.testsLeft === 0) return failed("No single test runs left. Use run_checks, then finish.");
    const { git, baseSha } = this.context;
    const sha = before ? baseSha : await this.currentCommit();
    const exists = (await git.tryShowFile(sha, path)) !== undefined;
    if (content == null && !exists)
      return failed(`${path} doesn't exist there. Give \`content\` to try a throwaway test.`);
    if (content != null && exists)
      return failed(`${path} is a file of the project. Give the throwaway test another name.`);
    this.testsLeft -= 1;
    this.hasRunAnything = true;
    const { result, output } = await this.runSingleTest(sha, { path, ...(content == null ? {} : { content }) });
    const where = before ? "on the project before your changes" : "on your changes";
    return { output: `${TEST_RESULTS[result]} ${where}:\n${output}` };
  }

  private async runChecks(): Promise<CallResult> {
    if (this.checksLeft === 0) {
      return failed("No check runs left. Finish what you are sure of and call finish: LarkCode checks it once more.");
    }
    this.checksLeft -= 1;
    this.hasRunAnything = true;
    const { git, baseSha, worktree, onChecking } = this.context;
    // A model that only looks whether the code works has changed nothing, and neither should its look.
    const formatted = this.holds(this.given) ? [] : await this.formatChanges();
    const note =
      formatted.length === 0
        ? ""
        : `\nLarkCode ran the formatter for these files, which changed ${formatted.join(", ")}. Read a part again before you edit it.`;
    const sha = await this.currentCommit();
    onChecking();
    const steps: CheckStep[] = ["setup", ...smokeSteps(await git.listFilesAt(sha))];
    const outcome = await worktree.run(sha, steps);
    if (outcome.ok) {
      const ran = outcome.passed.filter((step) => worktree.commandFor(step) !== undefined);
      if (ran.length === 0) return { output: "The project has no check commands set up, so nothing ran." };
      this.passedCommit = sha;
      const once =
        outcome.onceFailed === undefined
          ? ""
          : `\nOne test failed the first time and passed when run again: ${outcome.onceFailed}\nIf your changes can ` +
            "cause that (a timer or connection left open, say), fix it. Otherwise leave it alone.";
      // Not knowing this, a model looked up what was installed and wrote the lockfile by hand.
      const locks = [...this.changed.keys()].some(isDependencyManifest)
        ? "\nThe packages are installed as you changed them. LarkCode updates the lockfile to match and adds it to the chunk."
        : "";
      return { output: `Everything passes (${ran.join(", ")}).${locks}${once}${note}` };
    }
    const comparison = await compareWithBase(
      worktree,
      { sha: baseSha, files: await git.listFilesAt(baseSha) },
      outcome,
    );
    if (comparison.kind === "pre-existing") {
      return {
        output:
          `The ${outcome.step} command fails, but it failed the same way before this chunk, so it doesn't count ` +
          `against it. Leave it unless the chunk is meant to fix it.\n${describeFailure(outcome)}${note}`,
      };
    }
    return { output: describeFailure(outcome, comparison.kind === "added" ? comparison.lines : undefined) + note };
  }

  /**
   * Formats the changed files with their language's or project's own formatter (see `sourceFormatter`), and returns those it changed.
   * A file that wasn't formatted before the chunk is left alone: the chunk would change lines it has nothing to do with.
   */
  private async formatChanges(): Promise<string[]> {
    const { git, baseSha } = this.context;
    const changed = [...this.changed].flatMap(([path, content]) => (content === undefined ? [] : [{ path, content }]));
    if (changed.length === 0) return [];
    const format = sourceFormatter(git, await this.currentCommit());
    const formatted: string[] = [];
    for (const { path, content } of changed) {
      const result = await format(path, content);
      if (result === undefined || result === content) continue;
      const before = await git.tryShowFile(baseSha, path);
      if (before !== undefined && (await format(path, before)) !== before) continue;
      this.changed.set(path, result);
      this.commit = undefined;
      formatted.push(path);
    }
    return formatted;
  }

  /** What a file holds now, with an env file's values hidden; undefined when it doesn't exist. */
  private async currentFile(path: string): Promise<string | undefined> {
    const { git, baseSha } = this.context;
    if (this.changed.has(path)) return this.changed.get(path);
    return await hideIfEnvFile(git.cwd, path, await git.tryShowFile(baseSha, path));
  }

  private async currentCommit(): Promise<string> {
    const { git, baseSha } = this.context;
    if (this.changed.size === 0) return baseSha;
    this.commit ??= await git.commitFiles({
      base: baseSha,
      ...this.changes(),
      message: "LarkCode: chunk in progress",
    });
    return this.commit;
  }

  private changes(): ChangedFiles {
    const files = [...this.changed].flatMap(([path, content]) => (content === undefined ? [] : [{ path, content }]));
    const deleted = [...this.changed].flatMap(([path, content]) => (content === undefined ? [path] : []));
    return { files, ...(deleted.length > 0 ? { deleted } : {}) };
  }

  private result(said: Omit<TOutput, "files">): WithWholeFiles<TOutput> {
    return { ...said, ...this.changes() };
  }

  private estimatedSize(): number {
    return estimateRequestTokens({ system: this.system(), messages: this.messages, tools: this.tools });
  }

  /**
   * Keeps the conversation within the model's context window by clearing older tool output, a good part at a time so
   * the provider's prompt cache isn't lost on every turn. False when it is too full even so.
   */
  private async makeRoom(): Promise<boolean> {
    const { provider } = this.context;
    const room = await promptRoom(provider);
    const size = () => this.estimatedSize() + this.uncountedTokens;
    if (size() <= room * FULL_SHARE) return true;
    const withResults = this.messages.flatMap((message, i) => ((message.toolResults?.length ?? 0) > 0 ? [i] : []));
    for (const i of withResults.slice(0, -KEPT_RESULTS)) {
      const message = this.messages[i];
      if (!message) continue;
      this.messages[i] = {
        ...message,
        toolResults: message.toolResults?.map((result) =>
          result.output.length < MIN_CLEARED_CHARS ? result : { ...result, output: CLEARED_OUTPUT },
        ),
      };
    }
    return size() <= room;
  }
}

/** The tools that change files. */
const CHANGING_TOOLS: ReadonlySet<string> = new Set(["edit_file", "write_file", "delete_file"]);

/** What came of one call. */
type CallResult = Pick<ToolResult, "output" | "isError">;

/** How many times the same call may be made before anything changes. */
const MAX_REPEATS = 3;

/** How many turns before the last the model is told to wrap up. */
const LAST_CALL_TURNS = 5;

/** The tools that only look something up. */
const LOOKING_TOOLS: ReadonlySet<string> = new Set(["read_file", "search", "list_files", "read_design"]);

/** After how many look-ups in a row, each in a step of its own, the model is reminded to ask for several at once. */
const LONE_LOOKUPS = 2;

const LONE_LOOKUPS_NOTE =
  "You are looking things up one step at a time. Ask for everything else you need to see now, as several calls in one reply.";

const LONE_CHECK_NOTE =
  "You made your changes in one step and checked them in the next. From now on, end the reply that makes the last " +
  "change with `run_checks`: the calls of one reply run in order, so it sees the changes.";

const NO_TOOL_NOTE = "Keep working with the tools. If the chunk is complete, call finish.";
const LAST_CALL_NOTE = "Only a few steps are left. Complete the most important part, then call finish.";
const LAST_REQUEST_NOTE =
  "This is your last step: the chunk has used up its tokens. Make every change that is still missing in this one " +
  "reply, with as many `edit_file` and `write_file` calls as it takes, and end the same reply with `finish`. Don't " +
  "read, search or check anything more: LarkCode runs the checks afterwards.";
const CUT_OFF_NOTE =
  "Your reply was cut off at the output limit. Do less in one reply: write a long file's first part with " +
  "write_file, then add the rest with edit_file.";

/** For models that otherwise think in circles (see `DECISIVE_THINKING_RULE`). */
const BRISK_STEPS_RULE =
  "Think briefly between steps: decide the next step from what you know, take it, and learn from its result. Don't " +
  "reopen a decision unless a result contradicts it. Don't draft code in your thoughts, not even part of a file: work " +
  "out what it must do, then write it once, in the tool call.";

const REWRITE_NOTE =
  "Most of that file was already there. Next time send only what changes, with edit_file: it is quicker and can't " +
  "change the rest by accident.";

/** A file shorter than this is no trouble to write again. */
const MIN_REWRITE_LINES = 40;

/** Whether a long file was written again although at least three quarters of its lines stay. */
function isMostlyTheSame(before: string, after: string): boolean {
  const lines = before.split("\n");
  if (lines.length < MIN_REWRITE_LINES) return false;
  const kept = new Set(after.split("\n"));
  return lines.filter((line) => kept.has(line)).length >= lines.length * 0.75;
}

/** Shows the user what the model said with its calls, without the notes some models write to themselves in tags. */
function tellUser(text: string): void {
  const said = text.replace(/<(analysis|summary)>[\s\S]*?(?:<\/\1>|$)/g, "").trim();
  if (said !== "") narrate(said);
}

function problemsText(problems: readonly string[]): string {
  return (
    `LarkCode checked what you handed over, and it isn't right yet:\n${problems.map((p) => `- ${p}`).join("\n")}\n\n` +
    "Your changes are still in place. Work out the cause before you change anything: it may be in this chunk's code, " +
    "another file, a package or its version, or a tool's configuration. Fix it where it lies, check, and call finish."
  );
}

function pickResult({ output, isError }: CallResult): CallResult {
  return { output, ...(isError ? { isError } : {}) };
}

function failed(output: string): CallResult {
  return { output, isError: true };
}

function invalidCall(call: ToolCall, error?: z.ZodError): CallResult {
  return failed(`This call to ${call.name} can't be run: ${call.problem ?? (error ? z.prettifyError(error) : "")}`);
}

function report(message: string): void {
  reportActivity({ key: uniqueActivityKey("loop"), message, done: true });
}

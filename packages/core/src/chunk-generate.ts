import { t } from "@larkcode/i18n";
import { type ModelProvider, ProviderRequestError } from "@larkcode/providers";
import {
  type Budget,
  type CheckCommands,
  fileKind,
  PICTURES_FOLDER_VARIABLE,
  type PlanChunk,
  type PlanItem,
} from "@larkcode/schema";
import { narrate, narrateOpen } from "./activity.js";
import { NOT_THE_CODE_RULE, PROVE_CAUSE_RULES } from "./bug-hunt.js";
import { changedFiles } from "./changed-files.js";
import { type CheckStep, type CheckWorktree, smokeSteps } from "./checks.js";
import {
  type CheckedChunk,
  type CheckedChunkContext,
  type ChunkCodeEvent,
  type ChunkCodeReply,
  type ChunkProblems,
  chunkCodeOutputSchema,
  chunkPathRule,
  DEPENDENCY_FILE_RULE,
  EXISTING_TESTS_RULE,
  existingTests,
  FinishChunkSchema,
  FinishFixSchema,
  ownFileRules,
  REPLY_FILE_RULES,
  RETURN_FIXED_FILES,
  startWriting,
  writeCheckedChunkFiles,
} from "./chunk-code.js";
import { type FileChangeRules, type FilesPrompt, LOOP_FILE_RULES, type LoopStart } from "./chunk-loop.js";
import { chunkLineLimit, lineBudgetLine } from "./chunk-plan.js";
import { CODE_CRAFT_RULES } from "./code-craft.js";
import type { LatestVersionLookup } from "./dependency-versions.js";
import { renderDesignCode } from "./design-code.js";
import {
  type ChunkDesignReview,
  type DesignReviewContext,
  type EarlierCaptures,
  openEarlierPages,
  type ReviewedChunk,
  reviewChunkDesign,
} from "./design-review.js";
import { hexColorsIn } from "./design-system.js";
import { LarkCodeError } from "./errors.js";
import type { FixReviewer } from "./fix-review.js";
import { isGeneratedPath } from "./generated-files.js";
import type { GitHelper } from "./git.js";
import { textsForLater } from "./later-work.js";
import { leanDesigns, skillsNotNeeded } from "./lean-start.js";
import { reviewChunkLogic } from "./logic-review.js";
import { LoopSpending } from "./loop-spending.js";
import { drawEarlierPictures, drawsPictures, type Picture, reviewChunkPictures } from "./picture-review.js";
import type { ProjectExplorer } from "./project-tools.js";
import { bothSettled, REVIEW_LIMITS, ReviewLimit, type ReviewLimits } from "./review-limit.js";
import { singleTestRunner } from "./single-test.js";
import { renderCurrentFile } from "./snapshot.js";
import { uiKindOfFiles } from "./ui-skills.js";
import { writingGuide } from "./writing-guide.js";

/**
 * How many times the chunker may write a just-in-time chunk before LarkCode gives up: the first try plus two fixes.
 * Each round is a model call plus a build (and test) run, which can take minutes, so failures the project already had
 * don't cost one (see `compareWithBase`).
 */
export const MAX_CHUNK_GENERATE_ROUNDS = 3;

/**
 * How many times the chunker may fix what a review (of the logic, or the design) found: one fix, plus one more if that fix doesn't build.
 * The design review runs once, so it adds a model call, a page load and at most these rounds to a UI chunk. A page that still
 * differs from its mock after that is measured again (no model call) and gets the same rounds once more.
 */
export const MAX_REVIEW_FIX_ROUNDS = 2;

/** Input to the just-in-time chunk prompt. */
export interface ChunkGeneratePromptInput {
  spec: string;
  /** The HLD's mocks (see `splitDesignCode`); unset or "" without any. */
  designCode?: string;
  /** The numbers of the mocks the chunk builds (see `splitDesignCode`); unset when it doesn't say. */
  neededMocks?: readonly number[];
  /** The names of the design parts the input leaves out, for a model that can look them up (see `leanDesigns`). */
  heldBack?: readonly string[];
  /** The approved Low Level Design, or "" for a plan that has none. */
  lld: string;
  conventions: string;
  chunk: PlanChunk;
  /** 1-based position of the chunk in the plan, and the plan's length. */
  position: { index: number; total: number };
  /** The chunks after this one, so their items stay out of this chunk. */
  laterChunks: readonly PlanChunk[];
  /** The project as it is now, as prompt text (see `renderSnapshot`). */
  project: string;
  /**
   * The chunk's files as they are now; `content` is undefined for a file the chunk creates. `isInProject` says that
   * `project` already shows the file, so its contents aren't sent twice.
   */
  files: readonly { path: string; content: string | undefined; isInProject?: boolean }[];
  checks: CheckCommands | undefined;
  budget: Budget;
  /** Set on a retry: the previous attempt and what was wrong with it. */
  problems?: ChunkProblems;
}

/** Keeps the pictures the design review looks at up to date with the program's screens. */
const PICTURES_CHUNK_RULE =
  `The \`pictures\` command draws each screen of the program to its own PNG file (named after the screen) in the folder ` +
  `the environment variable ${PICTURES_FOLDER_VARIABLE} names, without opening a window. LarkCode compares those with the ` +
  "mocks after every chunk. It has to call the program's own drawing code with typical data, never a copy of it. When " +
  "this chunk adds a screen or a state worth seeing, add its picture to the program that draws them, also when the " +
  "chunk's items don't say so; that doesn't count against the budget. Draw at least one " +
  "after the program has run for a while with input going on (walked to an edge, a list scrolled to its end), since " +
  "that is where parts get cut off or end up on top of each other. The design review waits for the command and has " +
  "little time, so drawing everything has to take seconds: keep to about 20 pictures, one of each screen and only the " +
  "states and sizes that look different, and replace an old one rather than add another that shows much the same.";

/** How a chunk written in a loop starts: with every design in full, or with what it needs and the rest to look up. */
export type ChunkStart = "full" | "lean";

/**
 * Tells the chunker to leave every chunk's new code reachable by the user, in any language. LarkCode checks it after
 * each attempt (see `unwiredFiles`) and sends anything nothing uses back.
 */
export const WIRING_RULE =
  "Wire the chunk's new code in, so the user can try it by hand as soon as the chunk is in: every new module, " +
  "component, page, route, handler, command or class must be imported and mounted, registered, routed or called " +
  "by the code that runs (the entry point, router, parent component, main module or registry), and must replace " +
  "any stub or placeholder that stood in for it. When that code is in a file the chunk doesn't list, change that " +
  "existing file too, with only the lines the wiring needs. LarkCode sends back any new file nothing uses.";

/**
 * The chunker's prompt for writing one chunk of a just-in-time plan against the real project. `existingPaths` are the
 * project's files before the chunk: the chunker may change its program files to wire the chunk in. `start` is for a
 * loop only: a model that answers in one reply always gets the designs in full.
 */
export function chunkGeneratePrompt(
  chunk: PlanChunk,
  existingPaths: readonly string[] = [],
  start: ChunkStart = "full",
): FilesPrompt<ChunkGeneratePromptInput, ChunkCodeReply> {
  const wiringFiles = wiringFilesOf(existingPaths);
  const options = { anyFile: chunk.wholeRequest === true, tests: existingTests(existingPaths) };
  /** A small change or an added fix may be a bug the user reported. */
  const mayBeBug = chunk.wholeRequest === true || chunk.addedFix !== undefined;
  const system = (rules: FileChangeRules, causeRules: string) =>
    "You are the chunker in LarkCode, a coding harness that delivers an implementation to a human in small " +
    "chunks, each reviewed and explained before the next.\n\n" +
    "Write the code for one chunk of the plan, on top of the project exactly as it is now. Rules:\n" +
    "- Do exactly what the chunk's intent and items say: add or change each item, in its file, as its detail " +
    "describes. Nothing from a later chunk: no type, constant, config value, dependency or function that a later " +
    "chunk's items add, and no type or constant this chunk's own code doesn't use.\n" +
    "- The project must build after this chunk, and its tests must pass: LarkCode runs the check commands on the " +
    "result and sends any failure back to you. Before you answer, check every import against the project's real " +
    "exports and paths, every call against the real signatures, and that nothing is left unused (strict " +
    "compilers fail on an unused import, variable or parameter). A function a later chunk finishes may be a " +
    "stub that compiles.\n" +
    "- Keep the code already in the project, follow its style and naming, and extend files rather than rewrite " +
    "them.\n" +
    `- ${rules.change}\n` +
    "- Only change the chunk's files, plus what the wiring and test rules below need. Any other problem you come " +
    "across, such as an old bug or a test that fails now and then in code the chunk doesn't touch, stays as it is: " +
    "the user didn't ask for it here. Aim for the line budget; tests don't count against it.\n" +
    `- ${EXISTING_TESTS_RULE}\n` +
    `- ${WIRING_RULE}\n` +
    `- ${DEPENDENCY_FILE_RULE}\n` +
    "- Follow the conventions the user's edits taught.\n" +
    `- If the project already does everything the chunk asks, ${rules.nothingToDo}.\n` +
    (mayBeBug ? `\nWhen the user reported a bug:\n${causeRules}\n` : "\n") +
    `${CODE_CRAFT_RULES}\n\n` +
    writingGuide("code");
  return {
    role: "chunker",
    name: "chunk_code",
    system: system(REPLY_FILE_RULES, PROVE_CAUSE_RULES),
    schema: chunkCodeOutputSchema(chunk.files, wiringFiles, options),
    loop: {
      system: system(LOOP_FILE_RULES, PROVE_CAUSE_RULES + NOT_THE_CODE_RULE),
      finish: mayBeBug ? FinishFixSchema : FinishChunkSchema,
      pathProblem: chunkPathRule(chunk.files, wiringFiles, options),
      ...(options.anyFile ? {} : ownFileRules(chunk.files)),
      // A small change done in one chunk has a brief for a design, all of it about the chunk.
      ...(start === "lean" && !options.anyFile ? { start: leanStart } : {}),
      isFrugal: start === "lean",
    },
    render: (input) => renderChunkGenerateMessages(input),
  };
}

function leanStart(input: ChunkGeneratePromptInput): LoopStart<ChunkGeneratePromptInput> {
  const { designs, heldBack } = leanDesigns({ ...input, designCode: input.designCode ?? "" });
  return {
    input: { ...designs, heldBack: heldBack.map((part) => part.name) },
    heldBack,
    omitSkills: skillsNotNeeded(input),
  };
}

function renderChunkGenerateMessages(
  input: ChunkGeneratePromptInput,
): { role: "user" | "assistant"; content: string }[] {
  const {
    spec,
    designCode,
    heldBack = [],
    lld,
    conventions,
    chunk,
    position,
    laterChunks,
    project,
    files,
    checks,
    budget,
    problems,
  } = input;
  const parts = [
    chunk.wholeRequest ? `${WHOLE_REQUEST_RULE}\n\nThe brief:\n${spec}` : `Approved High Level Design:\n${spec}`,
    ...(lld.trim() === ""
      ? []
      : [
          `Approved Low Level Design (${heldBack.length > 0 ? "the parts every chunk follows" : "follow its file structure, schemas and flows"}):\n${lld}`,
        ]),
    ...(chunk.addedFix
      ? [
          `${ADDED_FIX_RULE}${chunk.addedFix.isPart ? ` ${FIX_PART_RULE}` : ""}\n\nWhat they asked for:\n${chunk.addedFix.request}`,
        ]
      : []),
    ...renderDesignCode(designCode),
    ...(heldBack.length === 0
      ? []
      : [
          "Left out above because this chunk probably doesn't need them. Read one with `read_design` if it turns out " +
            `you do:\n${heldBack.map((name) => `- ${name}`).join("\n")}`,
        ]),
    `Conventions:\n${conventions}`,
    `The project as it is now:\n${project}`,
    `Check commands: ${JSON.stringify(checks ?? {})}`,
    ...(checks?.pictures ? [PICTURES_CHUNK_RULE] : []),
    `This chunk (${position.index} of ${position.total}): ${chunk.title}\nIntent: ${chunk.intent}\n` +
      `Files: ${chunk.files.join(", ") || "(work out which from the project)"}\n${lineBudgetLine(chunkLineLimit(chunk, budget))}\n` +
      `Items:\n${renderItems(chunk.items ?? [])}`,
    ...chunk.attempts.map(
      (attempt) =>
        `The user rejected this approach for the chunk; don't repeat it: ${attempt.summary} (${attempt.reason ?? "no reason given"})`,
    ),
    laterChunks.length === 0
      ? "This is the last chunk of the plan."
      : `Later chunks (leave their items for them):\n${laterChunks.map(renderLaterChunk).join("\n")}`,
    ...files.map((file) => {
      if (file.content === undefined) return `${file.path} doesn't exist yet.`;
      if (file.isInProject) return `${file.path} is shown above, in the project as it is now.`;
      return renderCurrentFile(file.path, file.content);
    }),
  ];
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: parts.join("\n\n") }];
  if (!problems) return messages;
  return [
    ...messages,
    { role: "assistant", content: JSON.stringify(problems.previous) },
    {
      role: "user",
      content: `That chunk didn't pass LarkCode's checks:\n${problems.issues.map((i) => `- ${i}`).join("\n")}\n\n${RETURN_FIXED_FILES}`,
    },
  ];
}

/** Tells the chunker that the chunk is all of a small request, with no design or plan behind it. */
export const WHOLE_REQUEST_RULE =
  "This one chunk is the whole of a small change the user asked for in chat; nothing comes after it, and there is " +
  "no design to follow. Do everything the brief asks, all of it here, with the smallest edits that do it properly, " +
  "and leave unrelated code alone. The files listed are a starting point: change or add any other file it needs. If the " +
  "brief asks for something to be tried, measured or looked at, do that too; what you can't do here, say so in your last " +
  "message, and never write that it was done.";

/** What the chunker is told about a fix the user asked for in the chat while another chunk was on show. */
export const ADDED_FIX_RULE =
  "The designs above don't mention this chunk: the user asked for this fix in the chat while another chunk was on show. " +
  "Do everything they asked for, with the smallest edits that do it properly, and leave unrelated code alone. Find the " +
  "cause before you change anything. The files listed are a starting point: change or add any other file the fix needs.";

/** Added to `ADDED_FIX_RULE` when the user's message held other problems too. */
const FIX_PART_RULE =
  "Their message holds several separate problems, and each has a chunk of its own: here, do only the one in this " +
  "chunk's intent.";

/** The existing files a chunk may change to wire its code in: program code, not tests, config or generated files. */
function wiringFilesOf(paths: readonly string[]): string[] {
  return paths.filter((path) => fileKind(path) === "code" && !isGeneratedPath(path) && !path.startsWith(".harness/"));
}

function renderItems(items: readonly PlanItem[]): string {
  if (items.length === 0) return "- (none listed: follow the intent)";
  return items
    .map(
      (item) =>
        `- ${item.action} ${item.kind} ${item.name} in ${item.file}: ${item.detail}` +
        (item.usedBy === undefined ? "" : ` (used by ${item.usedBy})`),
    )
    .join("\n");
}

function renderLaterChunk(chunk: PlanChunk): string {
  const items = (chunk.items ?? []).map((item) => `${item.name} (${item.file})`).join(", ");
  return `- ${chunk.id} ${chunk.title}${items === "" ? "" : `: ${items}`}`;
}

/** What `generateChunk` needs. */
export interface GenerateChunkContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  /** The snapshot the chunk applies to. */
  baseSha: string;
  input: Omit<ChunkGeneratePromptInput, "problems">;
  /** How long the reviews and their fixes may hold the chunk back once it passes its checks. Default `REVIEW_LIMITS`. */
  reviewLimits?: ReviewLimits;
  /** Lets the chunker look at project files the request leaves out. */
  explorer?: ProjectExplorer;
  /** The project's files at `baseSha`; the chunker may change its program files to wire the chunk in. */
  existingPaths?: readonly string[];
  /** Set for a chunk that changes a web UI: its design is reviewed, and what the review finds is fixed once. */
  design?: DesignReviewContext;
  /** Set for a small change done in one chunk, which has no design: compares the screen before and after it. */
  screen?: FixReviewer;
  /** The model that reads the finished chunk for bugs and missed requirements. Unset: none does. */
  logicReviewer?: ModelProvider;
  /** Looks up packages' current versions, so a chunk that adds one at an old major version is sent back once. */
  latestVersion?: LatestVersionLookup;
  /** Whether a model that can may write the chunk in a loop (see `FilesWriter`). Default true. */
  loop?: boolean;
  /**
   * `lean` starts a loop with only the designs the chunk needs, and has what the reviews find fixed in the
   * conversation that wrote the chunk. The reviews then run at the same time, and dependencies are installed while the
   * model writes. Default `full`, where each review's fixes start a conversation of their own.
   */
  start?: ChunkStart;
  /**
   * With a lean start, hears the commit that passed its checks, before the reviews: most need no fix, so what comes
   * after the chunk can begin with it.
   */
  onChecked?: (sha: string) => void;
  onProgress: (event: ChunkCodeEvent) => void;
  signal?: AbortSignal;
}

/**
 * Writes one just-in-time chunk on top of `baseSha` and checks it: the build (and tests, when it changes one) must
 * pass, every type, enum and SCREAMING_CASE constant it adds must be used by its own code, and every new code file must
 * be wired into the program (see `unwiredFiles`), changing an existing file for that if need be. Problems go back to the
 * chunker, up to `MAX_CHUNK_GENERATE_ROUNDS`. With `logicReviewer`, a chunk that passes is read for bugs, and what is
 * found is fixed (see `reviewedLogic`). With `design`, a chunk that
 * passes then has its design reviewed (see `reviewChunkDesign`), and the chunker fixes what the review found in up to
 * `MAX_REVIEW_FIX_ROUNDS` (twice when the reviews still find something after it); a fix that never builds is dropped for the
 * chunk as it was. The reviews and their fixes have limited time (see `ReviewLimit`): when it is up, the last version that
 * passed its checks is the chunk, and the user hears what is still open. Returns the commit (objects
 * only), which is `baseSha`'s tree unchanged when the project already does what the chunk asks.
 * @throws LarkCodeError when the chunker fails or no attempt builds after the last round.
 */
export async function generateChunk(context: GenerateChunkContext): Promise<string> {
  const { design, worktree, reviewLimits = REVIEW_LIMITS } = context;
  const limit = new ReviewLimit(reviewLimits, context.signal);
  const { signal } = limit;
  const limited: LimitedContext = { ...context, design: design && { ...design, signal }, signal, limit };
  worktree.limitTo(signal);
  try {
    const checked = generateContext(limited);
    return await (context.start === "lean" ? generateLean(limited, checked) : generateFull(limited, checked));
  } finally {
    limit.stop();
    // The caller still brings the lockfiles in line with it.
    worktree.limitTo(undefined);
  }
}

/** A `GenerateChunkContext` whose `signal` also fires when the reviews have had their time. */
interface LimitedContext extends GenerateChunkContext {
  limit: ReviewLimit;
}

/** The chunk to hand over if the reviews' time is up now. */
interface HandOver {
  sha: string;
  /** What the user hears is unsettled about it; empty when nothing is known to be. */
  open: string;
}

/** What `review` returns, or, when its time is up first, the chunk as `handOver` has it by then. */
async function untilTimeIsUp(
  { limit }: LimitedContext,
  handOver: HandOver,
  review: () => Promise<string>,
): Promise<string> {
  try {
    return await review();
  } catch (err) {
    if (!limit.isUp) throw err;
    narrateOpen(
      t`The chunk passes its build and tests, and its reviews have had their time, so here it is. ${handOver.open || t`They hadn't finished, so look at it yourself when you try it.`}`,
    );
    return handOver.sha;
  }
}

/** `generateChunk` where each review's fixes come before the next review. */
async function generateFull(
  context: LimitedContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
): Promise<string> {
  const { limit } = context;
  const first = await writeCheckedChunkFiles(checked);
  limit.start();
  const handOver: HandOver = { sha: first.sha, open: "" };
  return untilTimeIsUp(context, handOver, async () => {
    const written = await reviewedLogic(context, checked, first, handOver);
    if (written.sha === first.sha) limit.onlyDesignLeft();
    handOver.sha = written.sha;
    handOver.open = "";
    const { issues, remaining, spoiled, isOfThrowawayPage } = await reviewedDesign(context, written);
    if (issues.length === 0) return written.sha;
    narrateDesignIssues(issues);
    const left = async (sha: string) => {
      const found = await remaining(sha);
      return found.length === 0 ? [] : designFixIssues(found, isOfThrowawayPage);
    };
    const review = { issues: designFixIssues(issues, isOfThrowawayPage), remaining: left, spoiled };
    return fixedAfterReview(context, checked, { ...review, written, handOver, isOnlyDesign: true });
  });
}

/** `generateChunk` for a lean start: both reviews read the same version, and what they find is fixed in one go. */
async function generateLean(
  context: LimitedContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
): Promise<string> {
  await checkBaseAhead(context, checked);
  const earlierPages = earlierPagesFor(context);
  const earlierPictures = earlierPicturesFor(context);
  // They only fail when the user stops the step, which may be before anything waits for them.
  earlierPages.catch(() => undefined);
  earlierPictures?.catch(() => undefined);
  try {
    const design = context.design && { ...context.design, earlierPages, earlierPictures };
    return await reviewedAtOnce({ ...context, design }, checked);
  } finally {
    // Their worktrees have to be gone before the chunk is handed over, also when the chunk failed.
    await Promise.allSettled([earlierPages, earlierPictures]);
  }
}

/**
 * Starts checking the project as it is before the chunk while the model writes: that installs its dependencies, and a
 * failure of the chunk's is compared with it.
 */
async function checkBaseAhead(
  { git, baseSha }: GenerateChunkContext,
  { writing }: CheckedChunkContext<ChunkGeneratePromptInput>,
): Promise<void> {
  const steps: CheckStep[] = ["setup", ...smokeSteps(await git.listFilesAt(baseSha))];
  void writing?.worktree.runAhead(baseSha, steps).catch(() => undefined);
}

/** The pages before the chunk, opened while the model writes; none for a chunk without a design review. */
async function earlierPagesFor(context: GenerateChunkContext): Promise<EarlierCaptures> {
  const { design } = context;
  const opened = design && openEarlierPages(design, await projectBeforeChunk(context, design));
  return (await opened) ?? { before: [], start: [] };
}

/** The program's pictures before the chunk, drawn while the model writes; undefined for a program that draws none. */
function earlierPicturesFor({ design, baseSha }: GenerateChunkContext): Promise<readonly Picture[]> | undefined {
  return design && drawsPictures(design) ? drawEarlierPictures(design, baseSha) : undefined;
}

async function reviewedAtOnce(
  context: LimitedContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
): Promise<string> {
  const written = await writeCheckedChunkFiles(checked);
  const isDone = !written.isFailing && written.sha !== context.baseSha;
  if (isDone && !checked.spending?.isSpent) context.onChecked?.(written.sha);
  context.limit.start();
  const handOver: HandOver = { sha: written.sha, open: "" };
  return untilTimeIsUp(context, handOver, () => reviewBoth(context, checked, { written, handOver }));
}

/** The commit of `written` once both reviews have read it and what they found is fixed. */
async function reviewBoth(
  context: LimitedContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
  { written, handOver }: { written: CheckedChunk; handOver: HandOver },
): Promise<string> {
  const designing = reviewedDesign(context, written);
  const [logic, { issues: design, remaining: designLeft, spoiled, isOfThrowawayPage }] = await bothSettled(
    logicIssues(context, written, { worktreeFree: designing }),
    designing,
  );
  if (design.length > 0) narrateDesignIssues(design);
  const issues = [
    ...(logic.length === 0 ? [] : [...logic, LOGIC_FIX_NOTE]),
    ...(design.length === 0 ? [] : designFixIssues(design, isOfThrowawayPage)),
  ];
  if (issues.length === 0) return written.sha;
  const isOnlyDesign = logic.length === 0;
  if (isOnlyDesign) context.limit.onlyDesignLeft();
  let fixesLogic = false;
  /** Each review that found something looks again, whatever kind of code the chunk is. */
  const remaining = async (sha: string) => {
    const lookingAtPage = designLeft(sha);
    const lookingAtCode = isOnlyDesign
      ? Promise.resolve([])
      : logicIssues(context, { ...written, sha }, { sentBack: logic, worktreeFree: lookingAtPage });
    const [logicLeft, pageLeft] = await bothSettled(lookingAtCode, lookingAtPage);
    fixesLogic = logicLeft.length > 0;
    return [...logicLeft, ...(pageLeft.length === 0 ? [] : designFixIssues(pageLeft, isOfThrowawayPage))];
  };
  // Going back to the page before the last fixes would also bring back the bugs they fixed.
  const canGoBack = () => !fixesLogic;
  const review = { issues, remaining, spoiled, canGoBack };
  return fixedAfterReview(context, checked, { ...review, written, handOver, isOnlyDesign });
}

const NOTHING_TO_FIX: ChunkDesignReview = { issues: [], remaining: async () => [], spoiled: async () => [] };

/**
 * What the design review finds in `written`; nothing for a chunk that isn't reviewed or changes nothing, or when the
 * review takes too long to look.
 */
async function reviewedDesign(context: LimitedContext, written: CheckedChunk): Promise<ChunkDesignReview> {
  const { limit } = context;
  const found = await limit.firstLook((signal) => firstDesignLook(context, written, signal));
  if (found !== undefined) return found;
  narrateOpen(
    t`The design review took too long to look at this chunk, so check how it looks yourself when you try it.`,
  );
  return NOTHING_TO_FIX;
}

async function firstDesignLook(
  context: LimitedContext,
  written: CheckedChunk,
  signal: AbortSignal,
): Promise<ChunkDesignReview> {
  const { screen, git, baseSha, input } = context;
  if (written.sha === baseSha) return NOTHING_TO_FIX;
  if (screen && !written.isFailing) {
    const look = (sha: string, stop = context.signal) => screen(sha, written.output.files, stop);
    return { ...NOTHING_TO_FIX, issues: await look(written.sha, signal), remaining: (sha) => look(sha) };
  }
  if (!context.design) return NOTHING_TO_FIX;
  const design = { ...context.design, signal };
  const { chunk, laterChunks } = input;
  const reviewed = {
    sha: written.sha,
    files: written.output.files,
    chunk,
    laterChunks,
    textsForLater: (sha: string) => textsForLater(git, { baseSha, sha }, laterChunks),
    before: await projectBeforeChunk(context, design),
  };
  return drawsPictures(design) ? reviewChunkPictures(design, reviewed) : reviewChunkDesign(design, reviewed);
}

function projectBeforeChunk(
  { git, baseSha, input, existingPaths }: GenerateChunkContext,
  { startSha, design }: DesignReviewContext,
): Promise<ReviewedChunk["before"]> {
  return projectBefore({ git, baseSha, existingPaths, files: input.files, startSha, keepsLook: design.isContinued });
}

function narrateDesignIssues(issues: readonly string[]): void {
  narrate(
    t`The design review found ${issues.length === 1 ? t`one thing` : t`${issues.length} things`} to fix in this chunk. I'm sending them back to the chunker:\n${issues.map((issue) => `- ${headline(issue)}`).join("\n")}`,
  );
}

/** The first line of an issue, whose details are for the model, without the colon that leads to them. */
function headline(issue: string): string {
  return (issue.split("\n")[0] ?? "").replace(/:$/, "");
}

/** Why a review's fixes were dropped, to follow "The fixes". */
function whyDropped(err: LarkCodeError): string {
  return err.cause instanceof ProviderRequestError
    ? t`couldn't be finished (${err.message})`
    : t`didn't pass the checks`;
}

/**
 * The commit of `written` with a review's `issues` fixed, and then once more with what `remaining` still finds on its
 * chunk. A fix that doesn't pass the checks is dropped for the version before it. So is a last one that spoiled the page,
 * after one more try, and the user hears what is still open; or, where that would lose more than the page's looks (`canGoBack`), what it spoiled is put right.
 * There is no second time when the chunker changed nothing for problems that are only the design review's (`isOnlyDesign`):
 * they aren't in the chunk's code. `handOver` is kept up to date with the version to show when the time is up.
 */
async function fixedAfterReview(
  context: LimitedContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
  {
    written,
    issues,
    remaining,
    spoiled,
    canGoBack = () => true,
    handOver,
    isOnlyDesign,
  }: ChunkDesignReview & {
    written: CheckedChunk;
    canGoBack?: () => boolean;
    handOver: HandOver;
    isOnlyDesign: boolean;
  },
): Promise<string> {
  try {
    handOver.open = stillOpen(issues);
    const fixed = await fixReviewed(checked, written, issues);
    if (isOnlyDesign && (await hasSameFiles(context.git, fixed.sha, written.sha))) {
      narrateOpen(t`The chunker found nothing to change in this chunk for the design review. ${stillOpen(issues)}`);
      return written.sha;
    }
    handOver.sha = fixed.sha;
    handOver.open = notLookedAtAgain(issues);
    const left = await remaining(fixed.sha);
    if (left.length === 0) return fixed.sha;
    handOver.open = stillOpen(left);
    narrate(t`The reviews still find problems after the fixes, so the chunker gets one more try at those.`);
    let kept = fixed;
    try {
      const last = await fixReviewed(checked, fixed, [...left, LAST_FIX_NOTE]);
      const worse = last.sha === fixed.sha ? [] : await spoiled(last.sha);
      if (worse.length === 0) return last.sha;
      if (canGoBack()) {
        narrate(t`The last fixes made the page look worse, so the chunker tries them once more on the version before.`);
        const again = await fixReviewed(checked, fixed, [...left, avoiding(worse), LAST_FIX_NOTE]);
        if (again.sha !== fixed.sha && (await spoiled(again.sha)).length === 0) return again.sha;
        narrateOpen(t`Those fixes didn't help either, so I kept the version before them. ${stillOpen(left)}`);
        return fixed.sha;
      }
      kept = last;
      handOver.sha = last.sha;
      handOver.open = stillOpen(worse);
      narrate(t`The last fixes made the page look worse, so the chunker puts that right.`);
      const repaired = await fixReviewed(checked, last, designFixIssues(worse));
      // A small repair can take the page apart too, and nothing else looks at it before the user does.
      if (repaired.sha !== last.sha && (await spoiled(repaired.sha)).length === 0) return repaired.sha;
      narrateOpen(t`That didn't put it right, so I kept the version before it. ${stillOpen(worse)}`);
      return last.sha;
    } catch (err) {
      if (!(err instanceof LarkCodeError) || context.signal?.aborted) throw err;
      narrateOpen(
        t`The last fixes ${whyDropped(err)}, so I kept the version before them. ${kept === fixed ? stillOpen(left) : ""}`,
      );
      return kept.sha;
    }
  } catch (err) {
    if (!(err instanceof LarkCodeError) || context.signal?.aborted) throw err;
    narrateOpen(t`The fixes ${whyDropped(err)}, so you get the chunk as it was before them. ${stillOpen(issues)}`);
    return written.sha;
  }
}

/**
 * `written` after its logic review: with what the reviewer found fixed, or as it was when it found nothing, when no fix
 * passes the checks, or when the chunk doesn't pass them itself (its errors are the user's to see first).
 */
async function reviewedLogic(
  context: GenerateChunkContext,
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
  written: CheckedChunk,
  handOver: HandOver,
): Promise<CheckedChunk> {
  const issues = await logicIssues(context, written);
  if (issues.length === 0) return written;
  handOver.open = stillOpen(issues);
  try {
    return await fixReviewed(checked, written, [...issues, LOGIC_FIX_NOTE]);
  } catch (err) {
    if (!(err instanceof LarkCodeError) || context.signal?.aborted) throw err;
    narrateOpen(
      t`The fixes for the logic review ${whyDropped(err)}, so you get the chunk as it was before them. ${stillOpen(issues)}`,
    );
    return written;
  }
}

/**
 * What the logic review finds in `written`, told to the user too. With a lean start its tests are run, once
 * `worktreeFree` is settled.
 */
async function logicIssues(
  { logicReviewer, git, worktree, baseSha, input, start, signal }: GenerateChunkContext,
  written: CheckedChunk,
  { sentBack, worktreeFree }: { sentBack?: readonly string[]; worktreeFree?: Promise<unknown> } = {},
): Promise<string[]> {
  if (!logicReviewer || written.isFailing || written.sha === baseSha) return [];
  // The designs in full, also after a lean start: the reviewer has to see a requirement the chunker wasn't shown.
  const { spec, lld, chunk, laterChunks } = input;
  const run = start === "lean" ? await singleTestRunner(git, worktree, baseSha) : undefined;
  const runTest =
    run &&
    (async (test: { path: string; content: string }) => {
      await worktreeFree;
      return run(written.sha, test);
    });
  const issues = await reviewChunkLogic(
    { reviewer: logicReviewer, depth: start === "lean" ? "thorough" : "standard", runTest, signal },
    { spec, lld, chunk, laterChunks, sentBack, files: await changedFiles(git, baseSha, written.sha) },
  );
  if (issues.length > 0) {
    narrate(
      t`The logic review found ${issues.length === 1 ? t`a problem` : t`${issues.length} problems`} in this chunk, which I'm sending back to the chunker:\n${issues.map((issue) => `- ${headline(issue)}`).join("\n")}`,
    );
  }
  return issues;
}

const LAST_FIX_NOTE =
  "This is the last round, and everything not named above is right by now. Make the smallest change that settles each " +
  "point, and don't rebuild, restyle or move anything else. Leave a point as it is when settling it would risk that.";

/** What an earlier try at the same fixes spoiled, so the next one doesn't. */
function avoiding(worse: readonly string[]): string {
  return (
    "An earlier try at these points was dropped, as it did this to the page. Settle them in another way:\n" +
    worse.map((problem) => `- ${problem}`).join("\n")
  );
}

/** What the user should look at, when the chunk is handed over with problems the reviews found. */
function stillOpen(left: readonly string[]): string {
  const known = left.filter((issue) => !REVIEW_NOTES.has(issue));
  return `Still open, so have a look at them yourself:\n${known.map((issue) => `- ${headline(issue)}`).join("\n")}`;
}

/** The same for problems the chunker made changes for that no review has seen. */
function notLookedAtAgain(sentBack: readonly string[]): string {
  const known = sentBack.filter((issue) => !REVIEW_NOTES.has(issue));
  return `The chunker made changes for these, but there was no time to check them, so have a look yourself:\n${known
    .map((issue) => `- ${headline(issue)}`)
    .join("\n")}`;
}

async function hasSameFiles(git: GitHelper, sha: string, other: string): Promise<boolean> {
  return (await git.treeOf(sha)) === (await git.treeOf(other));
}

const LOGIC_FIX_NOTE =
  "These come from another model's review of the chunk, which passes its checks. Look at each one in the code and " +
  "in the design's own words first: a test of the reviewer's only shows what the code does, not that it is wrong. " +
  "Fix the ones that are right, with a test where the project has tests, and leave the code as it is for any that " +
  "is wrong. Keep everything else the chunk does.";

/** What `projectBefore` needs: the chunk's files as they were at `baseSha`, and where the task began. */
export interface ProjectBeforeContext {
  git: GitHelper;
  baseSha: string;
  existingPaths?: readonly string[];
  files: ChunkGeneratePromptInput["files"];
  startSha: string;
  /** Whether the task keeps the look the project had when it began. */
  keepsLook?: boolean;
}

/** How many of the project's style files are read for the colours it already has. */
const MAX_STYLE_FILES = 60;

/** Whether a file is a stylesheet, or by its name defines a theme or tokens. */
function definesStyles(path: string): boolean {
  if (/\.(?:css|scss|sass|less|styl|pcss)$/i.test(path)) return true;
  return /(?:theme|tokens?|colou?rs?|palette|tailwind\.config)[^/]*\.(?:[cm]?[jt]sx?|json)$/i.test(path);
}

/** The project before the chunk, for the design review (see `ReviewedChunk`). */
export async function projectBefore({
  git,
  baseSha,
  existingPaths = [],
  files,
  startSha,
  keepsLook = false,
}: ProjectBeforeContext): Promise<ReviewedChunk["before"]> {
  const known = new Set(files.map(({ path }) => path));
  // A chunk uses colours by the names other files give them, so the whole look is needed, not only its own files'.
  const styles = keepsLook ? existingPaths.filter((path) => definesStyles(path) && !known.has(path)) : [];
  const shared = await Promise.all(
    styles.slice(0, MAX_STYLE_FILES).map(async (path) => hexColorsIn((await git.tryShowFile(baseSha, path)) ?? "")),
  );
  const colors = await Promise.all(
    files.map(async ({ path, content }) => {
      if (keepsLook) return hexColorsIn(content ?? "");
      const atStart = hexColorsIn((await git.tryShowFile(startSha, path)) ?? "");
      return hexColorsIn(content ?? "").filter((color) => !atStart.includes(color));
    }),
  );
  return {
    sha: baseSha,
    hasWebUi: uiKindOfFiles(existingPaths) === "web",
    startSha: uiKindOfFiles(await git.listFilesAt(startSha)) === "web" ? startSha : undefined,
    colors: [...new Set([...colors, ...shared].flat())],
  };
}

/** Has the chunker fix `issues` in a chunk that already passed its checks; throws when no fix passes them too. */
function fixReviewed(
  checked: CheckedChunkContext<ChunkGeneratePromptInput>,
  written: CheckedChunk,
  issues: readonly string[],
): Promise<CheckedChunk> {
  return writeCheckedChunkFiles({
    ...checked,
    rounds: MAX_REVIEW_FIX_ROUNDS,
    // A fix that doesn't pass falls back to the chunk as it passed before the review.
    keepFailing: false,
    problems: { previous: written.output, issues },
  });
}

/** The design review's issues as the chunker gets them: a fix to the chunk, keeping what already works. */
function designFixIssues(issues: readonly string[], isOfThrowawayPage = false): string[] {
  return [...issues, DESIGN_FIX_NOTE, ...(isOfThrowawayPage ? [THROWAWAY_PAGE_NOTE] : [])];
}

const DESIGN_FIX_NOTE =
  "These come from LarkCode's design review of the chunk's screenshots and styles. Fix them within the chunk's " +
  "files, the mocks and the design system, and keep everything else the chunk does. Move, resize or redraw a part " +
  "of the approved design that is in the wrong place; never hide it or take it out, at any width.";

const THROWAWAY_PAGE_NOTE =
  "The project's first page doesn't show what this chunk built, so the screenshots of states are of a page LarkCode " +
  "wrote for the review, with made-up people and data. That page isn't in the project, so don't look for it, and don't " +
  "start the program to find it. Check each problem against the chunk's own code: when that code is right, the made-up " +
  "page caused the problem, so change nothing for it and say so.";

/** What follows the reviews' problems, for the chunker only. */
const REVIEW_NOTES: ReadonlySet<string> = new Set([LOGIC_FIX_NOTE, DESIGN_FIX_NOTE, THROWAWAY_PAGE_NOTE]);

function generateContext(context: GenerateChunkContext): CheckedChunkContext<ChunkGeneratePromptInput> {
  const { input, start } = context;
  const checked: CheckedChunkContext<ChunkGeneratePromptInput> = {
    ...context,
    chunk: input.chunk,
    budget: input.budget,
    prompt: chunkGeneratePrompt(input.chunk, context.existingPaths, start),
    rounds: MAX_CHUNK_GENERATE_ROUNDS,
    // One count for the chunk, its logic fixes and its design fixes, which may each start a new conversation.
    spending: new LoopSpending(context.chunker),
    supportCheck: "retry",
    failure: (failures) =>
      `"${input.chunk.title}" didn't pass its checks after ${MAX_CHUNK_GENERATE_ROUNDS} attempts, so LarkCode ` +
      `didn't show it:\n${failures.map((i) => `  - ${i.split("\n")[0] ?? ""}`).join("\n")}\n` +
      `Run "larkcode next" to try again, or "larkcode back" to return to the previous chunk.`,
  };
  return start === "lean" ? { ...checked, writing: startWriting(checked) } : checked;
}

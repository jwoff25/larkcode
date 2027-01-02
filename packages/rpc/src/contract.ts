import { t } from "@larkcode/i18n";
import {
  BigRequestPlaceSchema,
  ChatAttachmentSchema,
  ChatAttachmentUploadSchema,
  ChatImageTypeSchema,
  ChatModeSchema,
  ChatTriggerSchema,
  ChatTurnSchema,
  ChunkIdSchema,
  ChunkSchema,
  CodeSelectionSchema,
  CommandApprovalSchema,
  EditCategorySchema,
  EnvVarNameSchema,
  FixPlaceSchema,
  GitHubWriteAccessSchema,
  GitShaSchema,
  HarnessProblemSchema,
  LanguageSchema,
  LayoutFileSchema,
  LayoutSettingSchema,
  MAX_BIG_REQUEST_CHARS,
  MAX_BIG_REQUEST_TITLE,
  MAX_CHAT_ATTACHMENTS,
  ManualTestModeSchema,
  ManualTestSchema,
  MarginNoteSchema,
  ModeSchema,
  OfferChoiceSchema,
  PhaseSchema,
  PlanChunkSchema,
  PlanSchema,
  ProjectPathSchema,
  ProjectSettingsSchema,
  ProviderKindSchema,
  QuizChoiceSchema,
  QuizModeSchema,
  QuizQuestionSchema,
  QuizResultSchema,
  RecoveryMethodSchema,
  RegionSchema,
  ReplanSchema,
  ReviewSchema,
  RoleSchema,
  SetupProviderSchema,
} from "@larkcode/schema";
import { z } from "zod";

/** A file the presented chunk changes, as it reads with the chunk applied. */
export const ChunkFileSchema = z.strictObject({
  file: ProjectPathSchema,
  /** The file's text at the chunk's `appliedSha`, or null when the chunk deletes it. */
  content: z.string().nullable(),
});
export type ChunkFile = z.infer<typeof ChunkFileSchema>;

/** A later chunk kept from before the user went back (see `HarnessView.keptChunks`). */
export const KeptChunkViewSchema = z.strictObject({ chunkId: ChunkIdSchema, isApproved: z.boolean() });
export type KeptChunkView = z.infer<typeof KeptChunkViewSchema>;

/** The chunk waiting for the user's decision, with what the UI needs to show it. */
export const PresentedChunkViewSchema = z.strictObject({
  chunk: ChunkSchema,
  /** 1-based position in the plan. */
  position: z.int().positive(),
  total: z.int().positive(),
  files: z.array(ChunkFileSchema),
});
export type PresentedChunkView = z.infer<typeof PresentedChunkViewSchema>;

/**
 * A quiz question as the user sees it before answering: the choices' text only, without the right answer, the
 * explanation or why each choice is right or wrong.
 */
export const QuizQuestionPromptSchema = QuizQuestionSchema.omit({ correct: true, explanation: true }).extend({
  choices: z.array(QuizChoiceSchema.shape.text).min(2).max(6),
});
export type QuizQuestionPrompt = z.infer<typeof QuizQuestionPromptSchema>;

/** One quiz round: open (questions only, so the answers stay hidden) or graded (with answers and the result). */
export const QuizRoundViewSchema = z.discriminatedUnion("graded", [
  z.strictObject({
    graded: z.literal(false),
    reexplanation: z.string().nullable(),
    questions: z.array(QuizQuestionPromptSchema).min(1),
  }),
  z.strictObject({
    graded: z.literal(true),
    reexplanation: z.string().nullable(),
    questions: z.array(QuizQuestionSchema).min(1),
    result: QuizResultSchema,
  }),
]);
export type QuizRoundView = z.infer<typeof QuizRoundViewSchema>;

/** The quiz on the presented chunk and the project's quiz settings. */
export const QuizViewSchema = z.strictObject({
  mode: QuizModeSchema,
  passThreshold: z.number().min(0).max(1),
  /** Empty until the quiz is started. */
  rounds: z.array(QuizRoundViewSchema),
});
export type QuizView = z.infer<typeof QuizViewSchema>;

/** The presented chunk's manual tests and the project's setting for them. */
export const ManualTestsViewSchema = z.strictObject({
  mode: ManualTestModeSchema,
  /** Null until the tests are written. */
  note: z.string().nullable(),
  /** What to do once before the tests to get the program running; empty until the tests are written or when none. */
  prerequisites: z.array(z.string()),
  /** Empty until the tests are written (or when the chunk has nothing to try by hand). */
  tests: z.array(ManualTestSchema),
  /** True once they are written. */
  isWritten: z.boolean(),
  /** Project-relative paths of the test data LarkCode prepared for the tests (deleted when they are done with). */
  testData: z.array(z.string()),
});
export type ManualTestsView = z.infer<typeof ManualTestsViewSchema>;

/** An interrupted step that can pick up where it stopped (`resume.json`). */
export const ResumeViewSchema = z.strictObject({
  /** The message or button that started it. */
  trigger: ChatTriggerSchema,
  /** How many model replies, check runs and answers it had finished. */
  savedSteps: z.int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type ResumeView = z.infer<typeof ResumeViewSchema>;

/** A fix the user asked for that isn't about the chunk on show, waiting to join the plan as a chunk of its own. */
export const WaitingFixViewSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  /** Where it goes; null until the user says. */
  place: FixPlaceSchema.nullable(),
  /** True when the user has to say where it goes (see `session.placeFix`). Nothing else waits for that. */
  asksPlace: z.boolean(),
  isPlanned: z.boolean(),
});
export type WaitingFixView = z.infer<typeof WaitingFixViewSchema>;

/**
 * A big request the user made while a plan was being delivered (see `BigRequestSchema`). `undecided`: the user has to
 * say where it goes. `drafting`, `failed`, `review`, `approved`: its change to the plan. `next-plan`: it waits to be
 * started as a plan of its own.
 */
export const BigRequestViewSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  request: z.string().min(1),
  /** The names of the files sent with it. */
  attachments: z.array(z.string()),
  suggested: BigRequestPlaceSchema,
  state: z.enum(["undecided", "drafting", "failed", "review", "approved", "next-plan"]),
  /** What it changes in the plan, once drafted. */
  addition: z
    .strictObject({
      hld: z.string().min(1),
      lld: z.string().min(1),
      chunks: z.array(PlanChunkSchema.pick({ title: true, intent: true, files: true, estLines: true })),
      /** The title of the chunk the new ones come before, or null when they come last. */
      before: z.string().nullable(),
    })
    .nullable(),
  /** With `failed`: why. */
  problem: z.string().nullable(),
});
export type BigRequestView = z.infer<typeof BigRequestViewSchema>;

/** A change the user makes to a big request that waits. */
export const BigRequestChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("place"), place: BigRequestPlaceSchema }),
  z.strictObject({
    type: z.literal("edit"),
    title: z.string().trim().min(1).max(MAX_BIG_REQUEST_TITLE),
    request: z.string().trim().min(1).max(MAX_BIG_REQUEST_CHARS),
  }),
  z.strictObject({ type: z.literal("remove") }),
  z.strictObject({ type: z.literal("approve") }),
  z.strictObject({ type: z.literal("revise"), feedback: z.string().trim().min(1) }),
]);
export type BigRequestChange = z.infer<typeof BigRequestChangeSchema>;

/** The session in a project that has LarkCode's state. */
export const HarnessViewSchema = z.strictObject({
  phase: PhaseSchema,
  mode: ModeSchema,
  chunkId: ChunkIdSchema.nullable(),
  /** `request.md`, or null before a spec has been asked for. */
  request: z.string().nullable(),
  /** `spec.md`, the High Level Design (a template until the planner writes it), or null if the file is missing. */
  spec: z.string().nullable(),
  /** `lld.md`, the Low Level Design of a just-in-time plan, or null before one is written (or for an answer-key plan). */
  lld: z.string().nullable(),
  plan: PlanSchema,
  /** Set while a chunk is applied and waiting (QUIZ, VERIFY, AWAIT_DECISION or RECONCILE). */
  presented: PresentedChunkViewSchema.nullable(),
  /** The presented chunk's quiz (set whenever `presented` is). */
  quiz: QuizViewSchema.nullable(),
  /** The presented chunk's manual tests (set whenever `presented` is). */
  manualTests: ManualTestsViewSchema.nullable(),
  /** The open review of the user's edits (RECONCILE only). */
  review: ReviewSchema.nullable(),
  /** 1-based numbers of the review items the user must answer or decide before the chunk can be approved. */
  pendingReviewItems: z.array(z.int().positive()),
  /**
   * The chunks after the current one that are kept from before the user went back, in plan order: getting to them
   * shows them at once, and an approved one comes back approved, while nothing before it changes.
   */
  keptChunks: z.array(KeptChunkViewSchema),
  /** The fixes the user asked for that haven't joined the plan yet. */
  waitingFixes: z.array(WaitingFixViewSchema),
  /** The big requests that wait to join the plan, or to become the next one. */
  bigRequests: z.array(BigRequestViewSchema),
  /** The re-plan being written or reviewed (REPLAN and REPLAN_REVIEW only). */
  replan: ReplanSchema.nullable(),
  /** The panel layout from `config.json`, or the preset that matches the mode. */
  layout: LayoutSettingSchema,
  /** The settings the Settings dialog edits, as `config.json` has them. */
  settings: ProjectSettingsSchema,
  /** The chat panel's conversation (`chat.json`), oldest turn first. */
  chat: z.array(ChatTurnSchema),
  /** The chat's mode, saved in `chat.json`. In explain mode every action that would change something is refused. */
  chatMode: ChatModeSchema,
  /** Work saved by a step that was cancelled or cut short by closing the app, which running it again reuses. */
  resume: ResumeViewSchema.nullable(),
});
export type HarnessView = z.infer<typeof HarnessViewSchema>;

/** What is wrong with a project's state, and what a restore would bring back. */
export const RecoveryViewSchema = z.strictObject({
  problems: z.array(HarnessProblemSchema).min(1),
  /** The checkpoint `session.recover` with `restore` would restore, or null when there is none to offer. */
  restorePoint: z.strictObject({ label: z.string().min(1), date: z.iso.datetime() }).nullable(),
});
export type RecoveryView = z.infer<typeof RecoveryViewSchema>;

const sessionViewSchema = z.strictObject({
  projectRoot: z.string().min(1),
  projectName: z.string().min(1),
  /** Null when the folder has no LarkCode state yet, or when it is broken (see `recovery`). */
  harness: HarnessViewSchema.nullable(),
  /** Set, with `harness` null, when LarkCode's state can't be read: the project opens to a recovery screen. */
  recovery: RecoveryViewSchema.optional(),
});

/** Everything a client renders for one project, read fresh from LarkCode's state and git. */
export interface SessionView extends z.infer<typeof sessionViewSchema> {}
/** Named rather than inferred: most methods return one, and spelled out each time their types are too long to emit. */
export const SessionViewSchema: z.ZodType<SessionView> = sessionViewSchema;

/** A file the code browser lists, with how many margin notes apply to it now. */
export const BrowsableFileSchema = z.strictObject({
  path: ProjectPathSchema,
  noteCount: z.int().min(0),
});
export type BrowsableFileView = z.infer<typeof BrowsableFileSchema>;

/** A file an approved chunk's commit changed, and whether a later revert undid that change. */
export const ChunkCommitFileSchema = z.strictObject({
  path: ProjectPathSchema,
  status: z.enum(["added", "modified", "deleted"]),
  reverted: z.boolean(),
});

/** An approved chunk's commit on the project's current branch, for the History panel. */
export const ChunkCommitViewSchema = z.strictObject({
  sha: GitShaSchema,
  chunkId: ChunkIdSchema,
  /** The commit's subject: the chunk's title when it was approved. */
  title: z.string(),
  /** The author date, ISO 8601. */
  date: z.string(),
  files: z.array(ChunkCommitFileSchema),
  reverted: z.enum(["none", "some", "all"]),
});
export type ChunkCommitView = z.infer<typeof ChunkCommitViewSchema>;

/** Token counts summed over some model calls. */
export const UsageTotalsSchema = z.strictObject({
  calls: z.int().nonnegative(),
  /** Every input token, cached or not. */
  inputTokens: z.int().nonnegative(),
  /** The input tokens the provider's prompt cache served. */
  cacheReadTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
});

/** The tokens the project's model calls have used, from `log.jsonl`: in all, and for each role. */
export const TokenUsageViewSchema = z.strictObject({
  total: UsageTotalsSchema,
  byRole: z.array(UsageTotalsSchema.extend({ role: RoleSchema })),
  /** When the first call was logged, ISO 8601. */
  since: z.string().optional(),
});
export type TokenUsageView = z.infer<typeof TokenUsageViewSchema>;

/** How much of a role's context window its latest prompt took. */
export const ContextUseSchema = z.strictObject({
  role: RoleSchema,
  /** The role's model now, as `<provider>:<model>`. */
  model: z.string().min(1),
  promptTokens: z.int().nonnegative(),
  maxContext: z.int().positive(),
  /** True when the provider reported no count, so `promptTokens` is an estimate. */
  isEstimate: z.boolean(),
});

/** What fills the models' context windows, for the meter beside the chat box. */
export const ContextUsageViewSchema = z.strictObject({
  /** The latest chat message's prompt, or null before the first one. */
  chat: ContextUseSchema.nullable(),
  /** The latest prompt of each role. */
  byRole: z.array(ContextUseSchema),
  /** The task's earlier turns: how many the models get as a summary, and how many in full. */
  conversation: z.strictObject({ summarizedTurns: z.int().nonnegative(), recentTurns: z.int().nonnegative() }),
});
export type ContextUsageView = z.infer<typeof ContextUsageViewSchema>;

/** One file in the code browser, with the margin notes that still apply to it, at the lines they are on now. */
export const BrowsedFileSchema = z.strictObject({
  path: ProjectPathSchema,
  /** The file's text, or null when it is binary or too large to show. */
  content: z.string().nullable(),
  notes: z.array(MarginNoteSchema),
  /** What the file is and does, in plain language, and whether it has stayed the same since; null when unknown. */
  summary: z.strictObject({ text: z.string(), isCurrent: z.boolean() }).nullable(),
});
export type BrowsedFileView = z.infer<typeof BrowsedFileSchema>;

/** What an action did, as short sentences for the user, and the session afterwards. */
export const ActionResultSchema = z.strictObject({
  notices: z.array(z.string()),
  view: SessionViewSchema,
});
export type ActionResult = z.infer<typeof ActionResultSchema>;

/** A project the user opened before, most recent first. */
export const RecentProjectSchema = z.strictObject({
  path: z.string().min(1),
  name: z.string().min(1),
  openedAt: z.iso.datetime(),
});
export type RecentProject = z.infer<typeof RecentProjectSchema>;

/** One API key variable the app knows about. The key itself never leaves the host. */
export const ApiKeyStatusSchema = z.strictObject({
  /** The environment variable a model reads its key from, such as `ANTHROPIC_API_KEY`. */
  name: EnvVarNameSchema,
  /** Saved in the app, encrypted with the OS keychain. A saved key is used instead of the environment's. */
  saved: z.boolean(),
  /** Set in the environment the app was started from. */
  inEnvironment: z.boolean(),
  /** Saved from the command line with `larkcode keys set`; used when the environment doesn't set it. */
  inKeysFile: z.boolean(),
});
export type ApiKeyStatus = z.infer<typeof ApiKeyStatusSchema>;

/** The API keys the app can use: the providers' default variables, the open project's, and any saved ones. */
export const ApiKeysViewSchema = z.strictObject({
  /** False when the OS offers no keychain encryption (some Linux desktops): keys can't be saved then. */
  canSave: z.boolean(),
  keys: z.array(ApiKeyStatusSchema),
});
export type ApiKeysView = z.infer<typeof ApiKeysViewSchema>;

/** The system language: what LarkCode's own text is in. */
export const AppLanguageSchema = z.strictObject({
  /** What the user chose; null follows the computer's language. */
  setting: LanguageSchema.nullable(),
  /** The language that comes to. */
  language: LanguageSchema,
});
export type AppLanguage = z.infer<typeof AppLanguageSchema>;

/** An API key as pasted: one token, no spaces. */
export const ApiKeyValueSchema = z
  .string()
  .trim()
  .min(1, { error: () => t`Paste the key first.` })
  .max(4096, { error: () => t`That is too long to be an API key.` })
  .regex(/^\S+$/, { error: () => t`An API key has no spaces or line breaks.` });

/** The ChatGPT account whose plan runs `chatgpt` models. Its tokens never leave the host. */
export const ChatGptStatusViewSchema = z.strictObject({
  isSignedIn: z.boolean(),
  /** The account's email; when signed out, the account that would be used again. Null when there is none. */
  email: z.string().nullable(),
});
export type ChatGptStatusView = z.infer<typeof ChatGptStatusViewSchema>;

/** The models one provider offers, to choose from in Settings. */
export const ModelListViewSchema = z.strictObject({
  models: z.array(
    z.strictObject({
      /** As `config.json` names it. */
      id: z.string().min(1),
      name: z.string().min(1),
      /** The most tokens it reads; null when the list doesn't say. */
      contextWindow: z.number().nullable(),
    }),
  ),
  /** `account`: the provider's own list for the user's key or sign-in. `catalog`: the public models.dev database. */
  from: z.enum(["account", "catalog"]),
  /** Why the provider's own list couldn't be read; null when it could. */
  problem: z.string().nullable(),
});
export type ModelListView = z.infer<typeof ModelListViewSchema>;

/** The GitHub connection: where the token comes from, whose it is, and what the chat may do with it. */
export const GitHubStatusViewSchema = z.strictObject({
  /**
   * Where the token comes from: saved in the app (keychain), saved with `larkcode keys set github`, the environment
   * (`GITHUB_TOKEN` or `GH_TOKEN`), or none.
   */
  tokenSource: z.enum(["app", "keysFile", "environment", "none"]),
  /** False when the OS offers no keychain encryption: the token can't be saved in the app then. */
  canSave: z.boolean(),
  /** The GitHub login the token belongs to, once checked. */
  login: z.string().nullable(),
  /** A classic token's scopes; null for fine-grained tokens, which GitHub doesn't report. */
  scopes: z.array(z.string()).nullable(),
  /** Why the token couldn't be checked (refused, network), or null. */
  error: z.string().nullable(),
  /** Whether the chat may write to GitHub, for every project. */
  writeAccess: GitHubWriteAccessSchema,
});
export type GitHubStatusView = z.infer<typeof GitHubStatusViewSchema>;

/** Which commands the open project's chat runs without asking. */
export const CommandApprovalViewSchema = z.strictObject({ approval: CommandApprovalSchema });
export type CommandApprovalView = z.infer<typeof CommandApprovalViewSchema>;

/** The folders and GitHub repositories attached to the open project's chat for context. */
export const ChatContextViewSchema = z.strictObject({
  /** Absolute, or starting with `~`. */
  folders: z.array(z.string().min(1)),
  /** `owner/repo`, or `owner/repo@branch`. */
  repositories: z.array(z.string().min(1)),
});
export type ChatContextView = z.infer<typeof ChatContextViewSchema>;

/** The outcome of testing one configured model with a sample planner prompt (`larkcode check-models`). */
export const ModelCheckViewSchema = z.strictObject({
  /** Such as `anthropic:claude-sonnet-5-5`. */
  model: z.string().min(1),
  /** The roles that use this model. */
  roles: z.array(RoleSchema),
  passed: z.boolean(),
  /** Why it failed, or how it passed (attempts and tokens) and any warnings. */
  details: z.array(z.string().min(1)),
});
export type ModelCheckView = z.infer<typeof ModelCheckViewSchema>;

const NoParamsSchema = z.strictObject({});

/** Identifies one terminal (a shell started by `terminal.open`) in a window. */
export const TerminalIdSchema = z.string().min(1).max(100);

/** The most shells (terminal tabs) one window runs at a time. */
export const TERMINAL_LIMIT = 8;

/** A terminal's size in character cells. */
const TerminalSizeSchema = z.strictObject({
  cols: z.int().min(2).max(1000),
  rows: z.int().min(1).max(500),
});

/** The terminal `terminal.open` started or reattached to. */
export const TerminalViewSchema = z.strictObject({
  terminalId: TerminalIdSchema,
  /** The shell's program, such as `/bin/zsh` or `powershell.exe`. */
  shell: z.string().min(1),
  /** The folder it started in: the project's root. */
  cwd: z.string().min(1),
  /** What it printed before this call (the end of it), for a page that reattaches after a reload. */
  backlog: z.string(),
});
export type TerminalView = z.infer<typeof TerminalViewSchema>;
/** A running terminal, as `terminal.list` names it. */
export const TerminalSummarySchema = TerminalViewSchema.pick({ terminalId: true, shell: true });
export type TerminalSummary = z.infer<typeof TerminalSummarySchema>;
const FeedbackParamsSchema = z.strictObject({ feedback: z.string().trim().min(1).optional() });
const ItemNumberSchema = z.int().positive();

/** One callable method: how its params and result are validated. */
export interface MethodSpec {
  params: z.ZodType;
  result: z.ZodType;
}

/**
 * Every method a client can call. The server validates params before a handler runs; the client validates results
 * before resolving. `app.*` methods belong to the client's host (a desktop window); `session.*` act on its project.
 */
export const RPC_METHODS = {
  "app.listRecentProjects": { params: NoParamsSchema, result: z.array(RecentProjectSchema) },
  /**
   * The project open in this window, or null when none is. A window the host opened with a project (a new window, or
   * one restored at launch) already has one when its page loads.
   */
  "app.currentProject": { params: NoParamsSchema, result: SessionViewSchema.nullable() },
  /**
   * Shows the host's folder picker and opens the chosen project. Null when the user cancels, or when the project opened
   * in another window: the one it is already open in, or a new one when this window already has a project, unless
   * `inThisWindow` asks to replace that project here (which cancels its action in progress).
   */
  "app.chooseProject": {
    params: z.strictObject({ inThisWindow: z.boolean().optional() }),
    result: SessionViewSchema.nullable(),
  },
  /** Opens a recent project, as `app.chooseProject` does with the picked folder. */
  "app.openProject": { params: z.strictObject({ path: z.string().min(1) }), result: SessionViewSchema.nullable() },
  "app.language": { params: NoParamsSchema, result: AppLanguageSchema },
  /** Changes the system language for every window; `app.languageChanged` tells them all. */
  "app.setLanguage": {
    params: z.strictObject({ setting: LanguageSchema.nullable() }),
    result: AppLanguageSchema,
  },
  "app.listApiKeys": { params: NoParamsSchema, result: ApiKeysViewSchema },
  /** Saves a key, encrypted with the OS keychain; models started after this use it. */
  "app.saveApiKey": {
    params: z.strictObject({ name: EnvVarNameSchema, value: ApiKeyValueSchema }),
    result: ApiKeysViewSchema,
  },
  "app.removeApiKey": { params: z.strictObject({ name: EnvVarNameSchema }), result: ApiKeysViewSchema },
  "app.chatGptStatus": { params: NoParamsSchema, result: ChatGptStatusViewSchema },
  /** Signs in to ChatGPT in the user's browser; answers once they finish there, or fails if they don't. */
  "app.signInToChatGpt": {
    params: z.strictObject({ useNewAccount: z.boolean() }),
    result: ChatGptStatusViewSchema,
  },
  /** Stops waiting for a sign-in the user gave up on. */
  "app.cancelChatGptSignIn": { params: NoParamsSchema, result: z.null() },
  /** Signs out. `isConfirmed` is false when ChatGPT couldn't be told, so the user can disconnect LarkCode there. */
  "app.signOutOfChatGpt": { params: NoParamsSchema, result: z.strictObject({ isConfirmed: z.boolean() }) },
  /** Shows the host's save dialog and writes the layout to a file to share; the path, or null when cancelled. */
  /** Checks the GitHub token with GitHub and says whose it is. */
  "app.githubStatus": { params: NoParamsSchema, result: GitHubStatusViewSchema },
  /** Saves a GitHub personal access token (as `GITHUB_TOKEN`, encrypted with the OS keychain) and checks it. */
  "app.saveGitHubToken": { params: z.strictObject({ value: ApiKeyValueSchema }), result: GitHubStatusViewSchema },
  "app.removeGitHubToken": { params: NoParamsSchema, result: GitHubStatusViewSchema },
  /** Sets whether the chat may write to GitHub, for every project. */
  "app.setGitHubWriteAccess": {
    params: z.strictObject({ access: GitHubWriteAccessSchema }),
    result: GitHubStatusViewSchema,
  },
  /** Which commands the open project's chat runs without asking: the project's own setting, else every project's. */
  "app.commandApproval": { params: NoParamsSchema, result: CommandApprovalViewSchema },
  /** Sets that for the open project. */
  "app.setCommandApproval": { params: CommandApprovalViewSchema, result: CommandApprovalViewSchema },
  /** What is attached to the open project's chat. */
  "app.chatContext": { params: NoParamsSchema, result: ChatContextViewSchema },
  /**
   * Shows the host's folder picker and attaches the chosen folder to the open project's chat: the chat may read it
   * freely, and sees what is in it. The page can't name a folder itself.
   */
  "app.attachFolder": { params: NoParamsSchema, result: ChatContextViewSchema },
  /** Attaches a GitHub repository (owner/repo, owner/repo@branch or its address) once GitHub says it exists. */
  "app.attachRepository": {
    params: z.strictObject({ repository: z.string().trim().min(3).max(300) }),
    result: ChatContextViewSchema,
  },
  /** Takes a folder or a repository, as `app.chatContext` lists it, off the open project's chat. */
  "app.detachContext": { params: z.strictObject({ entry: z.string().min(1) }), result: ChatContextViewSchema },
  "app.exportLayout": {
    params: LayoutFileSchema.pick({ name: true, dock: true }),
    result: z.strictObject({ path: z.string().min(1).nullable() }),
  },
  /** Shows the host's open dialog and reads a layout file; null when cancelled. */
  "app.importLayout": { params: NoParamsSchema, result: LayoutFileSchema.nullable() },
  "session.getView": { params: NoParamsSchema, result: SessionViewSchema },
  "session.init": {
    // `provider` puts every role on that provider's default model; without it, models are chosen later. `region`
    // picks the provider's mainland-China endpoint for the providers that have one.
    params: z.strictObject({
      mode: ModeSchema,
      provider: SetupProviderSchema.optional(),
      region: RegionSchema.optional(),
    }),
    result: ActionResultSchema,
  },
  "session.writeSpec": {
    params: z.union([
      z.strictObject({ request: z.string().trim().min(1) }),
      z.strictObject({ feedback: z.string().trim().min(1) }),
    ]),
    result: ActionResultSchema,
  },
  /**
   * Sends a chat message. Idle (SPEC or DONE), LarkCode answers it, does it as a quick change in one chunk, writes a full
   * spec, or offers a choice of how to do it, depending on its size and `mode`. While a spec or plan is under review a change request is
   * feedback on it. From any phase of a task it can also move the session as the user asks (approve, reject, back, go
   * back to a chunk, start over from the plan, the spec or a new request); otherwise it is answered. In explain mode (`mode`, or the chat's saved mode) it is only ever explained, and
   * the explanations of code are saved as margin notes. `attachments` are files sent with the message: new ones
   * (images and text files, checked and saved with LarkCode's files for the project) or ones an earlier message saved, when a
   * message is sent again. `code` is the lines the user selected in the Changes or Code panel, or the output they
   * selected in a terminal, to ask about: the models read the message as being about them.
   */
  "session.chat": {
    params: z.strictObject({
      message: z.string().trim().min(1).max(20_000),
      mode: ChatModeSchema,
      attachments: z
        .array(z.union([ChatAttachmentUploadSchema, ChatAttachmentSchema]))
        .max(MAX_CHAT_ATTACHMENTS)
        .optional(),
      code: CodeSelectionSchema.optional(),
    }),
    result: ActionResultSchema,
  },
  /** An image attached to a chat message, for the chat to show. Changes nothing. */
  "session.readAttachment": {
    params: z.strictObject({ attachment: ChatAttachmentSchema }),
    result: z.strictObject({ mediaType: ChatImageTypeSchema, data: z.string() }),
  },
  /** Switches the chat's mode. Explain mode is read-only: until the user leaves it, nothing in the project changes. */
  "session.setChatMode": { params: z.strictObject({ mode: ChatModeSchema }), result: ActionResultSchema },
  /**
   * Summarizes the conversation so far for the models, keeping `focus` above all when given. The messages stay in the
   * chat. Changes nothing else, so it works in explain mode too.
   */
  "session.compactChat": {
    params: z.strictObject({ focus: z.string().trim().min(1).max(2_000).optional() }),
    result: ActionResultSchema,
  },
  /**
   * Has the models forget the conversation so far, and drops the requests in it that were never started. The messages
   * stay in the chat, and the task, its designs and its chunks stay as they are.
   */
  "session.clearChat": { params: NoParamsSchema, result: ActionResultSchema },
  /** The project's files for the code browser (no LarkCode state, `.env` files or symbolic links). Changes nothing. */
  "session.listFiles": { params: NoParamsSchema, result: z.array(BrowsableFileSchema) },
  /** One file from `session.listFiles`, with its margin notes. Changes nothing. */
  "session.readFile": { params: z.strictObject({ path: ProjectPathSchema }), result: BrowsedFileSchema },
  /** The approved chunks' commits on the current branch, newest first. */
  "session.chunkCommits": { params: NoParamsSchema, result: z.array(ChunkCommitViewSchema) },
  /** The tokens the project's model calls have used, for the Settings dialog. Changes nothing. */
  "session.tokenUsage": { params: NoParamsSchema, result: TokenUsageViewSchema },
  /** How full the models' context windows are, for the meter beside the chat box. Changes nothing. */
  "session.contextUsage": { params: NoParamsSchema, result: ContextUsageViewSchema },
  /** Undoes a chunk commit, or only `files` of it, with a new commit on the current branch. */
  "session.revertCommit": {
    params: z.strictObject({ sha: GitShaSchema, files: z.array(ProjectPathSchema).min(1).optional() }),
    result: ActionResultSchema,
  },
  /** Takes up the open offer in a chat turn: draft a full plan, split it into chunks by feature, or do it in one chunk. */
  "session.takeOffer": {
    params: z.strictObject({ turnId: z.string().min(1), choice: OfferChoiceSchema }),
    result: ActionResultSchema,
  },
  "session.approve": { params: NoParamsSchema, result: ActionResultSchema },
  "session.plan": { params: FeedbackParamsSchema, result: ActionResultSchema },
  "session.next": { params: NoParamsSchema, result: ActionResultSchema },
  "session.back": { params: z.strictObject({ discardEdits: z.boolean() }), result: ActionResultSchema },
  "session.reject": {
    params: z.strictObject({ reason: z.string().trim().min(1).optional(), discardEdits: z.boolean() }),
    result: ActionResultSchema,
  },
  "session.replan": { params: FeedbackParamsSchema, result: ActionResultSchema },
  /**
   * Starts the task over from any phase, after saving a checkpoint: at the plan's review with every chunk undone
   * (`plan`), at the spec's review without a plan (`spec`), or at a blank request (`fresh`).
   */
  "session.restart": {
    params: z.strictObject({ to: z.enum(["plan", "spec", "fresh"]) }),
    result: ActionResultSchema,
  },
  /**
   * Goes back to an earlier, already presented chunk, taking the later ones out of the files (they are kept, see
   * `HarnessView.keptChunks`), or forward again to a later kept chunk through the approved ones in between.
   */
  "session.goToChunk": { params: z.strictObject({ chunkId: ChunkIdSchema }), result: ActionResultSchema },
  /**
   * Whether the user changed the project since approving the chunk on show, which they went back to look at. Moving
   * on then undoes the approval of the chunks kept after it. Takes a checkpoint, and changes nothing else.
   */
  "session.changedSinceApproval": { params: NoParamsSchema, result: z.boolean() },
  /** Starts the quiz on the presented chunk, or writes new questions after a failed round. */
  "session.startQuiz": { params: NoParamsSchema, result: ActionResultSchema },
  /** Grades the open round: one answer per question, in order. */
  "session.submitQuiz": { params: z.strictObject({ answers: z.array(z.string()).min(1) }), result: ActionResultSchema },
  "session.skipQuiz": { params: NoParamsSchema, result: ActionResultSchema },
  /** Has the explainer suggest manual tests for the presented chunk (or keeps the ones already suggested). */
  "session.startManualTests": { params: NoParamsSchema, result: ActionResultSchema },
  /** Checks off (or un-checks) manual tests by 1-based number. */
  "session.checkManualTests": {
    params: z.strictObject({ numbers: z.array(z.int().positive()).min(1), checked: z.boolean() }),
    result: ActionResultSchema,
  },
  "session.skipManualTests": { params: NoParamsSchema, result: ActionResultSchema },
  /** Explains the presented chunk again, another way, aimed at `focus` when given. */
  "session.reexplain": {
    params: z.strictObject({ focus: z.string().trim().min(1).optional() }),
    result: ActionResultSchema,
  },
  "session.decideReviewItem": {
    params: z.strictObject({ item: ItemNumberSchema, decision: z.enum(["accept", "reject"]) }),
    result: ActionResultSchema,
  },
  /** Answers a question in the review of the user's edits: with a kind of edit, or in the user's own words. */
  "session.answerReviewItem": {
    params: z.union([
      z.strictObject({ item: ItemNumberSchema, category: EditCategorySchema }),
      z.strictObject({ item: ItemNumberSchema, text: z.string().trim().min(1) }),
    ]),
    result: ActionResultSchema,
  },
  /** Saves the panel layout to the project's `config.json`. */
  "session.saveLayout": { params: z.strictObject({ layout: LayoutSettingSchema }), result: ActionResultSchema },
  /**
   * Saves the Settings dialog's settings to the project's `config.json`, also while a step runs: the step carries on
   * with the settings it started with. With `base`, the settings the dialog opened on, only what differs from it is
   * saved.
   */
  "session.saveSettings": {
    params: z.strictObject({ settings: ProjectSettingsSchema, base: ProjectSettingsSchema.optional() }),
    result: ActionResultSchema,
  },
  /** Saves where a fix that waits joins the plan (see `WaitingFixView`). It may be called while a step runs. */
  "session.placeFix": {
    params: z.strictObject({ fixId: z.string().min(1), place: FixPlaceSchema }),
    result: ActionResultSchema,
  },
  /** Changes a big request that waits (see `BigRequestView`). It may be called while a step runs. */
  "session.changeRequest": {
    params: z.strictObject({ id: z.string().min(1), change: BigRequestChangeSchema }),
    result: ActionResultSchema,
  },
  /** Starts a big request as the next plan, once the task is finished: writes its HLD. It replaces the old plan. */
  "session.startNextPlan": { params: z.strictObject({ id: z.string().min(1) }), result: ActionResultSchema },
  /** Sends a sample planner prompt to each model in the project's saved settings and reports which ones passed. */
  "session.checkModels": { params: NoParamsSchema, result: z.array(ModelCheckViewSchema) },
  /**
   * The models a provider offers, for a model entry as typed in Settings (it needn't be saved). Asks the user before a
   * key goes to a custom `baseUrl`. A list that can't be read is an answer with a `problem`, not an error.
   */
  "session.listModels": {
    params: z.strictObject({
      provider: ProviderKindSchema,
      baseUrl: z.string().min(1).optional(),
      apiKeyEnv: EnvVarNameSchema.optional(),
    }),
    result: ModelListViewSchema,
  },
  /** Answers a `session.question` notification. */
  "session.answerQuestion": {
    params: z.strictObject({ questionId: z.string().min(1), answer: z.string() }),
    result: z.null(),
  },
  /** Cancels the action in progress, if any. */
  "session.cancel": { params: NoParamsSchema, result: z.null() },
  /**
   * Recovers a project whose state is broken (`SessionView.recovery`), after backing it up: fixes what can be
   * fixed in place (`repair`), restores it from the newest sound checkpoint (`restore`), or removes it so the project
   * is set up again (`reset`). The project's own files are never changed.
   */
  "session.recover": { params: z.strictObject({ method: RecoveryMethodSchema }), result: ActionResultSchema },
  /** Throws away what an interrupted step saved (`HarnessView.resume`), so running it again starts from scratch. */
  "session.discardResume": { params: NoParamsSchema, result: ActionResultSchema },
  /** The shells running in the open project's folder, oldest first, for a page that reattaches after a reload. */
  "terminal.list": { params: NoParamsSchema, result: z.array(TerminalSummarySchema) },
  /**
   * Starts a new shell in the open project's folder (a new terminal tab; at most `TERMINAL_LIMIT`), or, given a
   * `terminalId`, reattaches to that running shell with what it printed so far, so hiding the terminal or reloading
   * the page keeps it. Its output arrives as `terminal.output`.
   */
  "terminal.open": {
    params: TerminalSizeSchema.extend({ terminalId: TerminalIdSchema.optional() }),
    result: TerminalViewSchema,
  },
  /** Types `data` (keystrokes or pasted text) into the terminal. */
  "terminal.write": {
    params: z.strictObject({ terminalId: TerminalIdSchema, data: z.string().min(1).max(1_000_000) }),
    result: z.null(),
  },
  "terminal.resize": {
    params: TerminalSizeSchema.extend({ terminalId: TerminalIdSchema }),
    result: z.null(),
  },
  /** Ends the terminal's shell and everything it runs. Other terminals keep running. */
  "terminal.kill": { params: z.strictObject({ terminalId: TerminalIdSchema }), result: z.null() },
} as const satisfies Record<string, MethodSpec>;

/** A command chosen from the host's menu or keyboard shortcut, for the client to carry out. */
export const MenuCommandSchema = z.enum([
  "openProject",
  "openProjectHere",
  "apiKeys",
  "github",
  "settings",
  "approve",
  "reject",
  "back",
  "next",
  "reexplain",
  "cancel",
  "toggleTerminal",
  "newTerminal",
]);
export type MenuCommand = z.infer<typeof MenuCommandSchema>;

/** Every notification the server sends to the client. */
export const RPC_NOTIFICATIONS = {
  /** The user picked another system language, in this window, another one or the menu. */
  "app.languageChanged": AppLanguageSchema,
  "app.menuCommand": z.strictObject({ command: MenuCommandSchema }),
  /**
   * A step of a long action, such as "Building...". With a `key`, a later notification with the same key updates that
   * step in place (a count going up, a command finishing) instead of adding another, until one says it is `done`.
   */
  "session.progress": z.strictObject({
    message: z.string().min(1),
    key: z.string().min(1).optional(),
    /** True on a keyed step's last update, when it has finished. */
    done: z.boolean().optional(),
    /** True for a note: a sentence on what LarkCode found or decided, shown as text rather than as a step. */
    note: z.boolean().optional(),
  }),
  /** Reasoning a model streams during the action in progress, for models that show it. */
  "session.reasoning": z.strictObject({ delta: z.string().min(1) }),
  /**
   * The planner has a clarifying question, with up to four suggested answers to offer as numbered choices (most
   * likely first); answer with `session.answerQuestion`: a suggestion's text, the user's own words, or "" to let the
   * planner decide.
   */
  "session.question": z.strictObject({
    questionId: z.string().min(1),
    question: z.string().min(1),
    suggestions: z.array(z.string().min(1)).max(4),
  }),
  /** The session changed by itself, between the user's steps: a fix planned in the background joined the plan. */
  "session.updated": z.strictObject({ view: SessionViewSchema }),
  /** Text a terminal printed (escape sequences included), in order. */
  "terminal.output": z.strictObject({ terminalId: TerminalIdSchema, data: z.string().min(1) }),
  /** A terminal's shell ended: `exitCode` is its exit code, or -1 when it was killed. */
  "terminal.exit": z.strictObject({ terminalId: TerminalIdSchema, exitCode: z.int() }),
} as const satisfies Record<string, z.ZodType>;

export type MethodName = keyof typeof RPC_METHODS;
export type NotificationName = keyof typeof RPC_NOTIFICATIONS;
export type MethodParams<M extends MethodName> = z.input<(typeof RPC_METHODS)[M]["params"]>;
export type MethodResult<M extends MethodName> = z.infer<(typeof RPC_METHODS)[M]["result"]>;
export type NotificationParams<N extends NotificationName> = z.infer<(typeof RPC_NOTIFICATIONS)[N]>;

/** Handlers for some methods, receiving parsed params. */
export type MethodHandlers<M extends MethodName = MethodName> = {
  [K in M]: (params: z.infer<(typeof RPC_METHODS)[K]["params"]>) => Promise<MethodResult<K>>;
};

/** True when `name` is a method in the contract. */
export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(RPC_METHODS, name);
}

/** True when `name` is a notification in the contract. */
export function isNotificationName(name: string): name is NotificationName {
  return Object.hasOwn(RPC_NOTIFICATIONS, name);
}

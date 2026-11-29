import {
  ChunkIdSchema,
  ChunkSchema,
  EditCategorySchema,
  ModeSchema,
  PhaseSchema,
  PlanSchema,
  ProjectPathSchema,
  ReplanSchema,
  ReviewSchema,
} from "@stepwise/schema";
import { z } from "zod";

/** A file the presented chunk changes, as it reads with the chunk applied. */
export const ChunkFileSchema = z.strictObject({
  file: ProjectPathSchema,
  /** The file's text at the chunk's `appliedSha`, or null when the chunk deletes it. */
  content: z.string().nullable(),
});
export type ChunkFile = z.infer<typeof ChunkFileSchema>;

/** The chunk waiting for the user's decision, with what the UI needs to show it. */
export const PresentedChunkViewSchema = z.strictObject({
  chunk: ChunkSchema,
  /** 1-based position in the plan. */
  position: z.int().positive(),
  total: z.int().positive(),
  files: z.array(ChunkFileSchema),
});
export type PresentedChunkView = z.infer<typeof PresentedChunkViewSchema>;

/** The session in a project that has `.harness/`. */
export const HarnessViewSchema = z.strictObject({
  phase: PhaseSchema,
  mode: ModeSchema,
  chunkId: ChunkIdSchema.nullable(),
  /** `request.md`, or null before a spec has been asked for. */
  request: z.string().nullable(),
  /** `spec.md` (a template until the planner writes it), or null if the file is missing. */
  spec: z.string().nullable(),
  plan: PlanSchema,
  /** Set while a chunk is applied and waiting (AWAIT_DECISION or RECONCILE). */
  presented: PresentedChunkViewSchema.nullable(),
  /** The open review of the user's edits (RECONCILE only). */
  review: ReviewSchema.nullable(),
  /** 1-based numbers of the review items the user must answer or decide before the chunk can be approved. */
  pendingReviewItems: z.array(z.int().positive()),
  /** The re-plan being written or reviewed (REPLAN and REPLAN_REVIEW only). */
  replan: ReplanSchema.nullable(),
});
export type HarnessView = z.infer<typeof HarnessViewSchema>;

/** Everything a client renders for one project, read fresh from `.harness/` and git. */
export const SessionViewSchema = z.strictObject({
  projectRoot: z.string().min(1),
  projectName: z.string().min(1),
  /** Null when the folder has no `.harness/` yet. */
  harness: HarnessViewSchema.nullable(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;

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

const NoParamsSchema = z.strictObject({});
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
  /** Shows the host's folder picker and opens the chosen project; null when the user cancels. */
  "app.chooseProject": { params: NoParamsSchema, result: SessionViewSchema.nullable() },
  "app.openProject": { params: z.strictObject({ path: z.string().min(1) }), result: SessionViewSchema },
  "session.getView": { params: NoParamsSchema, result: SessionViewSchema },
  "session.init": { params: z.strictObject({ mode: ModeSchema }), result: ActionResultSchema },
  "session.writeSpec": {
    params: z.union([
      z.strictObject({ request: z.string().trim().min(1) }),
      z.strictObject({ feedback: z.string().trim().min(1) }),
    ]),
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
  "session.decideReviewItem": {
    params: z.strictObject({ item: ItemNumberSchema, decision: z.enum(["accept", "reject"]) }),
    result: ActionResultSchema,
  },
  "session.answerReviewItem": {
    params: z.strictObject({ item: ItemNumberSchema, category: EditCategorySchema }),
    result: ActionResultSchema,
  },
  /** Answers a `session.question` notification. */
  "session.answerQuestion": {
    params: z.strictObject({ questionId: z.string().min(1), answer: z.string() }),
    result: z.null(),
  },
  /** Cancels the action in progress, if any. */
  "session.cancel": { params: NoParamsSchema, result: z.null() },
} as const satisfies Record<string, MethodSpec>;

/** A command chosen from the host's menu or keyboard shortcut, for the client to carry out. */
export const MenuCommandSchema = z.enum(["openProject", "approve", "reject", "back", "next", "cancel"]);
export type MenuCommand = z.infer<typeof MenuCommandSchema>;

/** Every notification the server sends to the client. */
export const RPC_NOTIFICATIONS = {
  "app.menuCommand": z.strictObject({ command: MenuCommandSchema }),
  /** A step of a long action, such as "Building...". */
  "session.progress": z.strictObject({ message: z.string().min(1) }),
  /** The planner has a clarifying question; answer with `session.answerQuestion`. */
  "session.question": z.strictObject({ questionId: z.string().min(1), question: z.string().min(1) }),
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

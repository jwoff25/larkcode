import { z } from "zod";
import { ChatAttachmentSchema, MAX_CHAT_ATTACHMENTS } from "./attachment.js";
import { ChunkIdSchema } from "./common.js";
import { PlanChunkSchema } from "./plan.js";

/** Where a big request goes: into the plan being delivered, or into a plan of its own after it. */
export const BigRequestPlaceSchema = z.enum(["this-plan", "next-plan"]);
export type BigRequestPlace = z.infer<typeof BigRequestPlaceSchema>;

/** What a big request changes in the plan being delivered, for the user to review before it joins the plan. */
export const PlanAdditionSchema = z.strictObject({
  /** Markdown: what it adds to and changes in the High Level Design. */
  hld: z.string().min(1),
  /** Markdown: what it adds to and changes in the Low Level Design. */
  lld: z.string().min(1),
  /** Its chunks, numbered from 001 on their own; they get the plan's next ids when they join it. */
  chunks: z.array(PlanChunkSchema).min(1),
  /** The chunk of the plan that builds on these and so comes after them, or null when they come last. */
  before: ChunkIdSchema.nullable(),
});
export type PlanAddition = z.infer<typeof PlanAdditionSchema>;

/** Longest title and text of a big request. */
export const MAX_BIG_REQUEST_TITLE = 120;
export const MAX_BIG_REQUEST_CHARS = 100_000;

/** A new feature or other big change the user asked for while a plan was being delivered. */
export const BigRequestSchema = z.strictObject({
  /** Names the request while it waits, such as "big-2". */
  id: z.string().min(1),
  title: z.string().min(1).max(MAX_BIG_REQUEST_TITLE),
  /** What the user asked for, in their words. */
  request: z.string().min(1).max(MAX_BIG_REQUEST_CHARS),
  attachments: z.array(ChatAttachmentSchema).max(MAX_CHAT_ATTACHMENTS),
  /** What LarkCode suggests, from how closely it belongs to the plan. */
  suggested: BigRequestPlaceSchema,
  /** Where the user wants it; null until they say. */
  place: BigRequestPlaceSchema.nullable(),
  /** For `this-plan`: what it changes, once that is drafted; null until then. */
  addition: PlanAdditionSchema.nullable(),
  /** What the user wants different in `addition`, until it is drafted again. */
  feedback: z.string().min(1).nullable(),
  /** True once the user approved `addition`, which then joins the plan between two steps. */
  isApproved: z.boolean(),
  /** Why the last draft failed, until it is tried again. */
  problem: z.string().min(1).nullable(),
});
export type BigRequest = z.infer<typeof BigRequestSchema>;

/** `big-requests.json`: the big requests that wait, in the order the user made them. */
export const BigRequestsSchema = z.strictObject({ requests: z.array(BigRequestSchema) });
export type BigRequests = z.infer<typeof BigRequestsSchema>;

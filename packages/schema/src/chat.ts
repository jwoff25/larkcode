import { z } from "zod";

/** Most turns `chat.json` keeps; older ones are dropped first. */
export const MAX_CHAT_TURNS = 200;
/** Most characters of model reasoning a turn keeps; the start is dropped first. */
export const MAX_CHAT_REASONING = 20_000;
/** Most steps a turn keeps; the earliest are dropped first. */
export const MAX_CHAT_STEPS = 200;

/**
 * How the chat handles a request. `code`: LarkCode judges its size, does a small change in one to a few chunks and
 * offers a full plan for anything bigger. `plan`: every request gets a reviewed spec and a full chunk plan.
 */
export const ChatModeSchema = z.enum(["code", "plan"]);
export type ChatMode = z.infer<typeof ChatModeSchema>;

/** What started a turn: a message the user typed, or a button they pressed (Approve, Reject, ...). */
export const ChatTriggerSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("message"), text: z.string().min(1), mode: ChatModeSchema }),
  z.strictObject({ type: z.literal("action"), label: z.string().min(1) }),
]);
export type ChatTrigger = z.infer<typeof ChatTriggerSchema>;

/**
 * One step LarkCode took during a turn, shown collapsed like a tool call: work it did (`step`), a clarifying
 * question the planner asked (`question`) and the user's answer to it (`answer`).
 */
export const ChatStepSchema = z.strictObject({
  kind: z.enum(["step", "question", "answer"]),
  text: z.string().min(1),
});
export type ChatStep = z.infer<typeof ChatStepSchema>;

/**
 * How the chat routed a message: answered it (`answer`), did it as a quick change (`quick`), wrote a full spec
 * (`plan`), offered a full plan (`offer`), or took it as feedback on the spec or plan under review (`feedback`).
 */
export const ChatRouteSchema = z.enum(["answer", "quick", "plan", "offer", "feedback"]);
export type ChatRoute = z.infer<typeof ChatRouteSchema>;

/**
 * An offer to draft a full plan for a request that is too big for a quick change: open until the user picks a full
 * plan (`plan`) or a quick change anyway (`quick`), or moves on (`dismissed`).
 */
export const ChatOfferSchema = z.strictObject({
  request: z.string().min(1),
  status: z.enum(["open", "plan", "quick", "dismissed"]),
});
export type ChatOffer = z.infer<typeof ChatOfferSchema>;

/** One exchange in the chat: what started it, what LarkCode thought and did, and its reply. */
export const ChatTurnSchema = z.strictObject({
  /** Unique within the chat, such as `t12`. */
  id: z.string().regex(/^t\d+$/),
  ts: z.iso.datetime(),
  trigger: ChatTriggerSchema,
  /** Set for messages, once LarkCode decided how to handle them. */
  route: ChatRouteSchema.optional(),
  /** The models' reasoning, where they show it, and the chat's own assessment of the request. */
  reasoning: z.string().max(MAX_CHAT_REASONING),
  steps: z.array(ChatStepSchema).max(MAX_CHAT_STEPS),
  /** LarkCode's reply, one paragraph per entry (light Markdown: `code`, **bold**, lists). */
  reply: z.array(z.string().min(1)),
  outcome: z.enum(["done", "failed", "cancelled"]),
  offer: ChatOfferSchema.optional(),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

/** `.harness/chat.json`: the conversation in the desktop app's chat panel, oldest turn first. */
export const ChatSchema = z.strictObject({
  turns: z.array(ChatTurnSchema).max(MAX_CHAT_TURNS),
});
export type Chat = z.infer<typeof ChatSchema>;

/** The chat before anything is said. */
export function emptyChat(): Chat {
  return { turns: [] };
}

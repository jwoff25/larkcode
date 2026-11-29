import { z } from "zod";

/** Request ids. The client numbers its requests; strings are accepted from other clients. */
export const RequestIdSchema = z.union([z.int(), z.string().min(1)]);
export type RequestId = z.infer<typeof RequestIdSchema>;

/** A JSON-RPC 2.0 request: a method call that expects a response with the same id. */
export const RpcRequestSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: RequestIdSchema,
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type RpcRequest = z.infer<typeof RpcRequestSchema>;

/** A JSON-RPC 2.0 notification: a one-way message with no id and no response. */
export const RpcNotificationSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type RpcNotification = z.infer<typeof RpcNotificationSchema>;

/** The error object of a failed call. */
export const RpcErrorSchema = z.strictObject({
  code: z.int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type RpcError = z.infer<typeof RpcErrorSchema>;

/** A JSON-RPC 2.0 response: a result or an error, never both. `id` is null only for unparseable requests. */
export const RpcResponseSchema = z.union([
  z.strictObject({ jsonrpc: z.literal("2.0"), id: RequestIdSchema, result: z.unknown() }),
  z.strictObject({ jsonrpc: z.literal("2.0"), id: RequestIdSchema.nullable(), error: RpcErrorSchema }),
]);
export type RpcResponse = z.infer<typeof RpcResponseSchema>;

/** Error codes from the JSON-RPC 2.0 spec, plus one in the server range for errors the user can act on. */
export const RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** A `StepwiseError`: the message is meant for the user, such as "Can't approve anything now". */
  userError: -32000,
} as const;

/**
 * Carries messages between a client and the server in one direction each way. Implementations: Electron IPC (the
 * desktop app) and an in-memory pair (tests). Messages are plain JSON values; each side validates what it receives.
 */
export interface RpcTransport {
  send(message: unknown): void;
  /** Calls `listener` for every message received. Returns a function that stops listening. */
  onMessage(listener: (message: unknown) => void): () => void;
}

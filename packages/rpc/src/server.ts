import { t } from "@larkcode/i18n";
import { z } from "zod";
import {
  isMethodName,
  type MethodHandlers,
  type MethodName,
  type NotificationName,
  type NotificationParams,
  RPC_METHODS,
  RPC_NOTIFICATIONS,
} from "./contract.js";
import { RPC_ERROR_CODES, type RpcError, RpcRequestSchema, type RpcResponse, type RpcTransport } from "./protocol.js";

/** Options for `serveRpc`. */
export interface ServeRpcOptions {
  transport: RpcTransport;
  handlers: MethodHandlers;
  /** True for errors whose message is meant for the user (sent as is); anything else is reported as a bug. */
  isUserError: (err: unknown) => err is Error;
  /** Called with errors that aren't user errors, so the host can log them. The client only sees a generic message. */
  onBug: (err: unknown, method: MethodName) => void;
}

/** The server side of a connection. */
export interface RpcServer {
  /** Sends a notification to the client; `params` are validated against the contract first. */
  notify<N extends NotificationName>(name: N, params: NotificationParams<N>): void;
  /** Stops handling messages. Calls already running still send their responses. */
  close(): void;
}

/**
 * Answers JSON-RPC requests arriving on `transport` with `handlers`. Every request is validated: an unknown method,
 * bad params or a malformed message gets an error response, and handlers only ever see parsed params.
 */
export function serveRpc(options: ServeRpcOptions): RpcServer {
  const { transport } = options;
  const stop = transport.onMessage((message) => {
    void handleMessage(message, options).then((response) => {
      if (response) transport.send(response);
    });
  });
  return {
    notify(name, params) {
      transport.send({ jsonrpc: "2.0", method: name, params: RPC_NOTIFICATIONS[name].parse(params) });
    },
    close: stop,
  };
}

/** The response to one incoming message, or undefined for a message that gets none (a notification). */
async function handleMessage(message: unknown, options: ServeRpcOptions): Promise<RpcResponse | undefined> {
  const request = RpcRequestSchema.safeParse(message);
  if (!request.success) {
    if (isNotificationShaped(message)) return undefined;
    return errorResponse(null, { code: RPC_ERROR_CODES.invalidRequest, message: "Invalid JSON-RPC request" });
  }
  const { id, method } = request.data;
  if (!isMethodName(method)) {
    return errorResponse(id, { code: RPC_ERROR_CODES.methodNotFound, message: `Unknown method: ${method}` });
  }
  const params = RPC_METHODS[method].params.safeParse(request.data.params ?? {});
  if (!params.success) {
    return errorResponse(id, {
      code: RPC_ERROR_CODES.invalidParams,
      message: `Invalid params for ${method}:\n${z.prettifyError(params.error)}`,
    });
  }
  try {
    const result = await callHandler(options.handlers, method, params.data);
    return { jsonrpc: "2.0", id, result };
  } catch (err) {
    if (options.isUserError(err)) return errorResponse(id, { code: RPC_ERROR_CODES.userError, message: err.message });
    options.onBug(err, method);
    return errorResponse(id, {
      code: RPC_ERROR_CODES.internalError,
      message: t`Something went wrong inside LarkCode. The details are in the app's log.`,
    });
  }
}

/**
 * Runs the handler for `method`. TypeScript can't relate a method name held in a variable to its handler's params
 * type, so the handler is widened here; the params were parsed with that same method's schema just before.
 */
function callHandler(handlers: MethodHandlers, method: MethodName, params: unknown): Promise<unknown> {
  const handler = handlers[method] as (params: unknown) => Promise<unknown>;
  return handler(params);
}

function errorResponse(id: RpcResponse["id"], error: RpcError): RpcResponse {
  return { jsonrpc: "2.0", id, error };
}

function isNotificationShaped(message: unknown): boolean {
  return typeof message === "object" && message !== null && "method" in message && !("id" in message);
}

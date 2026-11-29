import { z } from "zod";
import {
  isNotificationName,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type NotificationName,
  type NotificationParams,
  RPC_METHODS,
  RPC_NOTIFICATIONS,
} from "./contract.js";
import {
  type RequestId,
  RPC_ERROR_CODES,
  RpcNotificationSchema,
  RpcResponseSchema,
  type RpcTransport,
} from "./protocol.js";

/** A call that failed: the server's error, or a problem with the response. `code` is from `RPC_ERROR_CODES`. */
export class RpcCallError extends Error {
  override name = "RpcCallError";
  constructor(
    readonly code: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }

  /** True when the message is meant for the user (a `StepwiseError` on the server). */
  get isUserError(): boolean {
    return this.code === RPC_ERROR_CODES.userError;
  }
}

/** The client side of a connection: typed calls and notification listeners. */
export interface RpcClient {
  /** Calls `method` and resolves with its validated result. @throws RpcCallError when the call fails. */
  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  /** Listens for a notification. Returns a function that stops listening. */
  on<N extends NotificationName>(name: N, listener: (params: NotificationParams<N>) => void): () => void;
  /** Stops listening to the transport and rejects calls still waiting for a response. */
  close(): void;
}

/** Options for `createRpcClient`. */
export interface RpcClientOptions {
  /** Told about messages from the server that break the protocol; they are otherwise ignored. */
  onProtocolError?: (problem: string) => void;
}

interface PendingCall {
  method: MethodName;
  resolve: (result: unknown) => void;
  reject: (err: RpcCallError) => void;
}

/** Creates a client that sends JSON-RPC requests over `transport` and validates every response. */
export function createRpcClient(transport: RpcTransport, options: RpcClientOptions = {}): RpcClient {
  const reportProblem = options.onProtocolError ?? ((problem: string) => console.error(`LarkCode RPC: ${problem}`));
  const pending = new Map<RequestId, PendingCall>();
  const listeners = new Map<NotificationName, Set<(params: unknown) => void>>();
  let nextId = 1;

  const settle = (message: unknown): void => {
    const response = RpcResponseSchema.safeParse(message);
    if (!response.success) {
      reportProblem("received a message that is neither a response nor a notification");
      return;
    }
    const { id } = response.data;
    const call = id === null ? undefined : pending.get(id);
    if (!call || id === null) {
      reportProblem(`received a response for unknown request ${String(id)}`);
      return;
    }
    pending.delete(id);
    if ("error" in response.data) {
      call.reject(new RpcCallError(response.data.error.code, response.data.error.message));
      return;
    }
    const result = RPC_METHODS[call.method].result.safeParse(response.data.result);
    if (result.success) {
      call.resolve(result.data);
      return;
    }
    const problem = `invalid result for ${call.method}:\n${z.prettifyError(result.error)}`;
    call.reject(new RpcCallError(RPC_ERROR_CODES.internalError, problem));
  };

  const dispatch = (message: unknown): void => {
    const notification = RpcNotificationSchema.safeParse(message);
    if (!notification.success) {
      settle(message);
      return;
    }
    const { method } = notification.data;
    if (!isNotificationName(method)) {
      reportProblem(`received an unknown notification ${method}`);
      return;
    }
    const params = RPC_NOTIFICATIONS[method].safeParse(notification.data.params);
    if (!params.success) {
      reportProblem(`invalid params for notification ${method}`);
      return;
    }
    for (const listener of listeners.get(method) ?? []) listener(params.data);
  };

  const stop = transport.onMessage(dispatch);

  return {
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        // The result was validated with this method's own schema in `settle`.
        pending.set(id, { method, resolve: resolve as (result: unknown) => void, reject });
        transport.send({ jsonrpc: "2.0", id, method, params });
      });
    },
    on(name, listener) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      // Notifications are validated with this name's own schema in `dispatch`.
      const widened = listener as (params: unknown) => void;
      set.add(widened);
      return () => set.delete(widened);
    },
    close() {
      stop();
      for (const call of pending.values()) {
        call.reject(new RpcCallError(RPC_ERROR_CODES.internalError, "The connection to LarkCode was closed."));
      }
      pending.clear();
    },
  };
}

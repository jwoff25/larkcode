import type { RpcTransport } from "./protocol.js";

/**
 * Two connected in-memory transports: what one sends, the other receives, on a later microtask (as a real transport
 * would deliver it). Messages are copied with `structuredClone`, as Electron IPC copies them. For tests and for
 * running a client and server in one process.
 */
export function createMemoryTransportPair(): [RpcTransport, RpcTransport] {
  const listeners: [Set<(message: unknown) => void>, Set<(message: unknown) => void>] = [new Set(), new Set()];
  const end = (receive: Set<(message: unknown) => void>, peer: Set<(message: unknown) => void>): RpcTransport => ({
    send(message) {
      const copy = structuredClone(message);
      queueMicrotask(() => {
        for (const listener of peer) listener(copy);
      });
    },
    onMessage(listener) {
      receive.add(listener);
      return () => receive.delete(listener);
    },
  });
  return [end(listeners[0], listeners[1]), end(listeners[1], listeners[0])];
}

import type { RpcTransport } from "@larkcode/rpc";

/** The one IPC channel JSON-RPC messages travel on, in both directions. */
export const RPC_CHANNEL = "larkcode:rpc";

/** What the preload script exposes to the renderer as `window.larkcode`: a JSON-RPC transport and nothing else. */
export type LarkcodeBridge = RpcTransport;

import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import { type LarkcodeBridge, RPC_CHANNEL } from "../shared/ipc.js";

// Runs in the sandboxed preload context. The page gets one JSON-RPC pipe to the main process and nothing else:
// no Node, no ipcRenderer, no other channels. The main process validates every message it receives.
const bridge: LarkcodeBridge = {
  send(message) {
    ipcRenderer.send(RPC_CHANNEL, message);
  },
  onMessage(listener) {
    const handle = (_event: IpcRendererEvent, message: unknown) => listener(message);
    ipcRenderer.on(RPC_CHANNEL, handle);
    return () => {
      ipcRenderer.removeListener(RPC_CHANNEL, handle);
    };
  },
};

contextBridge.exposeInMainWorld("larkcode", bridge);

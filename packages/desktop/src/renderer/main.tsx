import { createRpcClient } from "@larkcode/rpc";
import { mountApp } from "@larkcode/ui";
import "@larkcode/ui/styles.css";
import type { LarkcodeBridge } from "../shared/ipc.js";

declare global {
  interface Window {
    /** Exposed by the preload script. */
    larkcode: LarkcodeBridge;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
void mountApp(root, createRpcClient(window.larkcode));

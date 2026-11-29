import { createRpcClient } from "@stepwise/rpc";
import { mountApp } from "@stepwise/ui";
import "@stepwise/ui/styles.css";
import type { LarkcodeBridge } from "../shared/ipc.js";

declare global {
  interface Window {
    /** Exposed by the preload script. */
    larkcode: LarkcodeBridge;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
mountApp(root, createRpcClient(window.larkcode));

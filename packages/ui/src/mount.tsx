import type { RpcClient } from "@stepwise/rpc";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.js";
import { createShikiHighlighter } from "./highlight.js";

/** Renders the LarkCode UI into `element`, talking to the session through `client`. */
export function mountApp(element: HTMLElement, client: RpcClient): void {
  createRoot(element).render(
    <StrictMode>
      <App client={client} highlighter={createShikiHighlighter()} />
    </StrictMode>,
  );
}

import { setLanguage } from "@larkcode/i18n";
import type { RpcClient } from "@larkcode/rpc";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.js";
import { ErrorBoundary } from "./error-boundary.js";
import { createShikiHighlighter } from "./highlight.js";

/** Renders the LarkCode UI into `element`, talking to the session through `client`. */
export async function mountApp(element: HTMLElement, client: RpcClient): Promise<void> {
  // Before anything is drawn, so the window doesn't open in one language and change to another.
  const language = await client.call("app.language", {}).then(
    (app) => app.language,
    () => undefined,
  );
  if (language !== undefined) setLanguage(language);
  createRoot(element).render(
    <StrictMode>
      <ErrorBoundary>
        <App client={client} highlighter={createShikiHighlighter()} />
      </ErrorBoundary>
    </StrictMode>,
  );
}

import type { PageCapture, PageRenderer, Viewport } from "@larkcode/core";
import { BrowserWindow, session as electronSession } from "electron";
import { isSameOrigin, PREVIEW_PARTITION, previewWebPreferences } from "./window-security.js";

/** How long a page may take to load before the capture gives up. */
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

/** How long a loaded page gets to render (fonts, a framework's first paint) before it is measured and captured. */
export const PAGE_SETTLE_MS = 1_000;

/**
 * A page renderer for the design review (see `PageRenderer` in core): one hidden window per capture, resized to each
 * viewport in turn, that loads the page, runs the audit script and screenshots it. Popups, permission requests and
 * navigation to another site are refused. (One window rather than one per viewport: a page loaded in a new window
 * just after the last one closed can fail with ERR_FAILED, as the closing window takes the shared renderer with it.)
 */
export function createElectronPageRenderer(): PageRenderer {
  let isSessionReady = false;
  return {
    capture: async (url, options) => {
      if (!isSessionReady) {
        const previews = electronSession.fromPartition(PREVIEW_PARTITION);
        previews.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
        previews.setPermissionCheckHandler(() => false);
        isSessionReady = true;
      }
      const window = previewWindow(url);
      try {
        const captures: PageCapture[] = [];
        for (const viewport of options.viewports) {
          options.signal?.throwIfAborted();
          captures.push(await captureAt(window, url, viewport, options.script));
        }
        return captures;
      } finally {
        window.destroy();
      }
    },
  };
}

/** What a dev server draws over the page on its own, such as Next's badge: no part of the design. */
const HIDE_DEV_TOOLS =
  "nextjs-portal, #devtools-indicator, astro-dev-toolbar, .tsqd-parent-container { display: none !important; }";

/** A hidden window for previewing `url`, which can't open popups, attach webviews or leave `url`'s site. */
function previewWindow(url: string): PreviewWindow {
  const window = new BrowserWindow({ show: false, useContentSize: true, webPreferences: previewWebPreferences() });
  const contents = window.webContents;
  const origin = new URL(url).origin;
  const consoleErrors: string[] = [];
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, target) => {
    if (!isSameOrigin(target, origin)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // Each time a page loads, as a dev server may load one again once it has compiled it.
  contents.on("dom-ready", () => void contents.insertCSS(HIDE_DEV_TOOLS).catch(() => undefined));
  contents.on("console-message", (event) => {
    if (event.level === "error") consoleErrors.push(event.message);
  });
  return Object.assign(window, { consoleErrors });
}

type PreviewWindow = BrowserWindow & { consoleErrors: string[] };

async function captureAt(window: PreviewWindow, url: string, viewport: Viewport, script: string): Promise<PageCapture> {
  const contents = window.webContents;
  window.setContentSize(viewport.width, viewport.height);
  window.consoleErrors.length = 0;
  await withTimeout(contents.loadURL(url), PAGE_LOAD_TIMEOUT_MS, `${url} didn't load within 30s`);
  await new Promise((resolve) => setTimeout(resolve, PAGE_SETTLE_MS));
  const audit: unknown = JSON.parse(String(await contents.executeJavaScript(script, true)));
  const image = await contents.capturePage();
  // A high-density screen captures at 2x or more; the model needs the page at its CSS size.
  const sized = image.getSize().width > viewport.width ? image.resize({ width: viewport.width }) : image;
  return {
    viewport,
    screenshot: { mediaType: "image/png", data: sized.toPNG().toString("base64") },
    audit,
    consoleErrors: [...window.consoleErrors],
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

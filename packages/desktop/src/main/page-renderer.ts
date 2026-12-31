import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PageCapture, PageRenderer, Viewport } from "@larkcode/core";
import { BrowserWindow, session as electronSession, net } from "electron";
import { mayOpen, previewFile } from "./preview-files.js";
import { previewPartition, previewWebPreferences } from "./window-security.js";

/** How long a page may take to load before the capture gives up. */
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

/** How long a loaded page gets to render (fonts, a framework's first paint) before it is measured and captured. */
export const PAGE_SETTLE_MS = 1_000;

/**
 * A page renderer for the design review (see `PageRenderer` in core): one hidden window per capture, resized to each
 * viewport in turn, that loads the page, runs the audit script and screenshots it. Popups, permission requests,
 * navigation to another site and files outside the page's folder are refused. (One window rather than one per viewport:
 * a page loaded in a new window just after the last one closed can fail with ERR_FAILED, as the closing window takes
 * the shared renderer with it.)
 */
export function createElectronPageRenderer(): PageRenderer {
  const idle: PreviewSession[] = [];
  let created = 0;
  return {
    capture: async (url, options) => {
      const session = idle.pop() ?? createPreviewSession(previewPartition(++created));
      const consoleErrors: string[] = [];
      const folder = url.startsWith("file:") ? (options.folder ?? dirname(fileURLToPath(url))) : undefined;
      session.current = { folder, onRefused: (reason) => consoleErrors.push(reason) };
      const window = previewWindow({ url, folder, partition: session.partition, consoleErrors });
      try {
        const captures: PageCapture[] = [];
        for (const viewport of options.viewports) {
          options.signal?.throwIfAborted();
          captures.push(await captureAt(window, url, viewport, options.script));
        }
        return captures;
      } finally {
        window.destroy();
        session.current = undefined;
        // What the page left running or stored (a service worker, say) mustn't see the next page's files. A session
        // that can't be cleared is not used again.
        await session.clear().then(
          () => idle.push(session),
          () => undefined,
        );
      }
    },
  };
}

/** A session previews load in, one at a time, and what the preview in it now may load. */
interface PreviewSession {
  partition: string;
  current: { folder: string | undefined; onRefused: (reason: string) => void } | undefined;
  clear(): Promise<void>;
}

/** Sets up a session that grants no permissions and loads only the files `previewFile` allows. */
function createPreviewSession(partition: string): PreviewSession {
  const previews = electronSession.fromPartition(partition);
  const session: PreviewSession = { partition, current: undefined, clear: () => previews.clearStorageData() };
  previews.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previews.setPermissionCheckHandler(() => false);
  previews.protocol.handle("file", async (request) => {
    const { current } = session;
    const file = await previewFile(request.url, current?.folder);
    if (file.ok) return net.fetch(file.url, { bypassCustomProtocolHandlers: true });
    current?.onRefused(file.reason);
    return Response.error();
  });
  return session;
}

/** What a dev server draws over the page on its own, such as Next's badge: no part of the design. */
const HIDE_DEV_TOOLS =
  "nextjs-portal, #devtools-indicator, astro-dev-toolbar, .tsqd-parent-container { display: none !important; }";

/** A hidden window for previewing `url`, which can't open popups, attach webviews or leave `url`'s site or `folder`. */
function previewWindow(options: {
  url: string;
  folder: string | undefined;
  partition: string;
  consoleErrors: string[];
}): PreviewWindow {
  const { url, folder, partition, consoleErrors } = options;
  const webPreferences = previewWebPreferences(partition);
  const window = new BrowserWindow({ show: false, useContentSize: true, webPreferences });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, target) => {
    if (!mayOpen(target, url, folder)) event.preventDefault();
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

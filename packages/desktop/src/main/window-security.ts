/**
 * The Electron security baseline (PLAN.md section 2): no Node in the renderer, an isolated, sandboxed preload, a
 * strict content security policy and no navigation away from the app. Kept free of Electron imports so it can be
 * tested on its own.
 */

/**
 * The `webPreferences` every LarkCode window is created with. Chromium's spellchecker is on, so prose fields (the chat
 * box above all) underline misspelt words; fields that take code, paths, names or keys turn it off with
 * `spellCheck={false}`.
 */
export function secureWebPreferences(preloadPath: string): {
  preload: string;
  contextIsolation: true;
  nodeIntegration: false;
  sandbox: true;
  webSecurity: true;
  spellcheck: true;
} {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    spellcheck: true,
  };
}

/**
 * The content security policy for the renderer. Only the app's own scripts run and nothing is fetched from
 * elsewhere. In development, Vite injects CSS as `<style>` tags and pushes updates over a local websocket, so those
 * two are allowed there and nowhere else.
 *
 * `<style>` elements the page creates itself are allowed everywhere (`style-src-elem`): the terminal (xterm.js) sizes
 * and colours its text with them, and Mermaid styles its diagrams with them. That can't run code or fetch anything
 * (images, fonts and connections stay limited to the app), and `style="..."` attributes stay blocked.
 */
export function contentSecurityPolicy(mode: "development" | "production"): string {
  const isDev = mode === "development";
  return [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self'${isDev ? " 'unsafe-inline'" : ""}`,
    "style-src-elem 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${isDev ? " ws://localhost:* ws://127.0.0.1:*" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** True when a window may load `url`: only the app's own page (the dev server, or the bundled file). */
export function isAppUrl(url: string, appUrl: string): boolean {
  let target: URL;
  let app: URL;
  try {
    target = new URL(url);
    app = new URL(appUrl);
  } catch {
    // Unparseable URLs are never the app.
    return false;
  }
  if (app.protocol === "file:") return target.protocol === "file:" && target.pathname === app.pathname;
  return target.origin === app.origin;
}

/**
 * True when an IPC message may reach the session: it must come from the window's top-level frame showing the app's
 * own page. Subframes and pages that somehow navigated elsewhere are ignored.
 */
export function isTrustedSender(sender: { url: string | undefined; isMainFrame: boolean }, appUrl: string): boolean {
  return sender.isMainFrame && sender.url !== undefined && isAppUrl(sender.url, appUrl);
}

/** URLs the app hands to the system browser when a page asks to open a new window: plain https links only. */
export function isExternalLink(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    // Unparseable: never opened.
    return false;
  }
}

/**
 * The in-memory session previews load in: nothing they store (cookies, local storage) outlives the app, and none of
 * it mixes with the app's own pages.
 */
export const PREVIEW_PARTITION = "larkcode-preview";

/**
 * The `webPreferences` a preview window gets: the page is code a model wrote, or a site the user linked, so it runs
 * like any web page, sandboxed, with no Node, no preload and no access to the app.
 */
export function previewWebPreferences(): {
  partition: string;
  contextIsolation: true;
  nodeIntegration: false;
  sandbox: true;
  webSecurity: true;
  spellcheck: false;
  backgroundThrottling: false;
} {
  return {
    partition: PREVIEW_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    spellcheck: false,
    // Hidden windows otherwise slow their timers, and some UIs render from them.
    backgroundThrottling: false,
  };
}

/** Whether `url` is on `origin` (a file URL's origin is "null", so every file counts as one site). */
export function isSameOrigin(url: string, origin: string): boolean {
  if (!URL.canParse(url)) return false;
  return new URL(url).origin === origin;
}

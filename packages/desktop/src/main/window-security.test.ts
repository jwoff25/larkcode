import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  isAppUrl,
  isExternalLink,
  isSameOrigin,
  isTrustedSender,
  PREVIEW_PARTITION,
  previewWebPreferences,
  secureWebPreferences,
} from "./window-security.js";

describe("secureWebPreferences", () => {
  it("isolates and sandboxes the renderer with no Node access, with the spellchecker on", () => {
    expect(secureWebPreferences("/app/out/preload/index.cjs")).toEqual({
      preload: "/app/out/preload/index.cjs",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    });
  });
});

describe("contentSecurityPolicy", () => {
  it("allows only the app's own scripts, styles and connections in production", () => {
    const policy = contentSecurityPolicy("production");

    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("style-src 'self';");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("img-src 'self' data:;");
    expect(policy).toContain("font-src 'self';");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("lets the page add <style> elements (the terminal and diagrams use them), but no inline scripts or style attributes", () => {
    const policy = contentSecurityPolicy("production");
    const inline = policy.split("; ").filter((directive) => directive.includes("'unsafe-inline'"));

    expect(inline).toEqual(["style-src-elem 'self' 'unsafe-inline'"]);
  });

  it("allows Vite's injected styles and local websocket in development, but never inline scripts", () => {
    const policy = contentSecurityPolicy("development");

    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
    expect(policy).toContain("connect-src 'self' ws://localhost:* ws://127.0.0.1:*");
    expect(policy).toContain("script-src 'self';");
  });
});

describe("isAppUrl", () => {
  it("accepts pages on the dev server's origin only", () => {
    expect(isAppUrl("http://localhost:5173/index.html", "http://localhost:5173")).toBe(true);
    expect(isAppUrl("http://localhost:5174/", "http://localhost:5173")).toBe(false);
    expect(isAppUrl("https://example.com/", "http://localhost:5173")).toBe(false);
  });

  it("accepts only the bundled page itself when the app is loaded from a file", () => {
    const app = "file:///Applications/LarkCode/out/renderer/index.html";

    expect(isAppUrl(`${app}#plan`, app)).toBe(true);
    expect(isAppUrl("file:///etc/passwd", app)).toBe(false);
    expect(isAppUrl("not a url", app)).toBe(false);
  });
});

describe("isTrustedSender", () => {
  const app = "file:///Applications/LarkCode/out/renderer/index.html";

  it("accepts only the top-level frame showing the app's page", () => {
    expect(isTrustedSender({ url: app, isMainFrame: true }, app)).toBe(true);
    expect(isTrustedSender({ url: app, isMainFrame: false }, app)).toBe(false);
    expect(isTrustedSender({ url: "https://example.com/", isMainFrame: true }, app)).toBe(false);
    expect(isTrustedSender({ url: undefined, isMainFrame: true }, app)).toBe(false);
  });
});

describe("isExternalLink", () => {
  it("opens only https links in the browser", () => {
    expect(isExternalLink("https://example.com/docs")).toBe(true);
    expect(isExternalLink("http://example.com/")).toBe(false);
    expect(isExternalLink("file:///etc/passwd")).toBe(false);
    expect(isExternalLink("javascript:alert(1)")).toBe(false);
    expect(isExternalLink("not a url")).toBe(false);
  });
});

describe("design review previews", () => {
  it("load sandboxed, without Node, in their own in-memory session", () => {
    expect(previewWebPreferences()).toEqual({
      partition: PREVIEW_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    });
    expect(PREVIEW_PARTITION.startsWith("persist:")).toBe(false);
  });

  it("may only navigate within the site they opened", () => {
    expect(isSameOrigin("http://localhost:5173/scores", "http://localhost:5173")).toBe(true);
    expect(isSameOrigin("https://evil.example/", "http://localhost:5173")).toBe(false);
    expect(isSameOrigin("not a url", "http://localhost:5173")).toBe(false);
  });
});

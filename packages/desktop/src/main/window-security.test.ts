import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, isAppUrl, secureWebPreferences } from "./window-security.js";

describe("secureWebPreferences", () => {
  it("isolates and sandboxes the renderer with no Node access", () => {
    expect(secureWebPreferences("/app/out/preload/index.cjs")).toEqual({
      preload: "/app/out/preload/index.cjs",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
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
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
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

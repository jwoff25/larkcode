import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

// jsdom does no layout, so these read the stylesheet: the rules that keep the terminal from scrolling the window.

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (!match?.[1]) throw new Error(`No rule for ${selector} in styles.css`);
  return match[1];
}

describe("the terminal panel's styles", () => {
  it("clip the screen without making it scrollable, so xterm.js's hidden input below it can't scroll the window", () => {
    expect(rule(".terminal-screen")).toMatch(/overflow: clip;/);
  });

  it("show the panel's background, not xterm.js's black viewport, under the last row", () => {
    expect(rule(".terminal-screen .xterm .xterm-viewport")).toMatch(/background-color: transparent;/);
  });

  it("let the panel shrink in a short window, down to the smallest terminal", () => {
    const panel = rule(".terminal-panel");
    expect(panel).toMatch(/flex: 0 1 auto;/);
    expect(panel).toMatch(/min-height: 120px;/);
  });
});

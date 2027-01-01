import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

// jsdom does no layout, so these read the stylesheet: the rules that keep the chat box in view in a short window.

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (!match?.[1]) throw new Error(`No rule for ${selector} in styles.css`);
  return match[1];
}

describe("the chat's styles in a short window", () => {
  it("let what waits above the chat box shrink and scroll", () => {
    expect(rule(".chat-pending")).toMatch(/min-height: 0;/);
    expect(rule(".chat-pending")).toMatch(/overflow-y: auto;/);
  });

  it("keep what waits above the chat box to a share of the chat, so the conversation stays readable", () => {
    expect(rule(".chat-pending")).toMatch(/max-height: 45%;/);
  });

  it("never shrink the chat box", () => {
    expect(rule(".chat-footer")).toMatch(/flex: none;/);
    expect(rule(".composer")).toMatch(/flex: none;/);
  });

  it("keep room for the chat above a tall terminal", () => {
    expect(rule(".workspace-body")).toMatch(/min-height: 240px;/);
  });
});

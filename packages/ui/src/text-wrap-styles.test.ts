import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

// jsdom does no layout, so these read the stylesheet: the rules that keep long unbroken text inside its panel.

/** The declarations of the first rule whose selector list starts with `selector` on its own line. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}(?:,\\n[^{]*)? \\{([^}]*)\\}`).exec(css);
  if (!match?.[1]) throw new Error(`No rule for ${selector} in styles.css`);
  return match[1];
}

describe("long unbroken text", () => {
  it("wraps anywhere in panels, the chat, dialogs and inline code", () => {
    const wrap = /(?:^|\n)\.panel,\n\.chat,\n\.dialog,\n:not\(pre\) > code \{\n {2}overflow-wrap: anywhere;\n\}/;
    expect(css).toMatch(wrap);
  });

  it("can shrink beside a checkbox, icon or number in a flex row", () => {
    expect(rule(".chat-step > span")).toMatch(/min-width: 0;/);
  });
});

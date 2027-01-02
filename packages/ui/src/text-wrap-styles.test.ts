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

describe("file tabs", () => {
  it("go on to another row instead of breaking file names, folders and tags into pieces", () => {
    expect(rule(".file-group")).toMatch(/flex-wrap: wrap;/);
    expect(css).toMatch(/\n\.file-group-label,\n\.file-tab-name \{[^}]*white-space: nowrap;/);
    expect(rule(".new-file-tag")).toMatch(/white-space: nowrap;/);
  });
});

describe("long lines of code", () => {
  it("wrap in every code view", () => {
    const codeViews = [".code-text", ".patch", ".code-block", ".md-code", ".code-selection-text"].join(",\n");
    expect(css).toContain(`${codeViews} {\n  tab-size: 4;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}`);
  });

  it("are never kept whole by another rule", () => {
    expect(css).not.toMatch(/white-space: pre;/);
    expect(css).not.toMatch(/min-width: max-content;/);
  });
});

import { describe, expect, it } from "vitest";
import { contextMenuChoices } from "./context-menu.js";

describe("contextMenuChoices", () => {
  it("offers spelling suggestions and Add to Dictionary, but never a web search of the selection", () => {
    const choices = contextMenuChoices(true);

    expect(choices.showLearnSpelling).toBe(true);
    expect(choices.labels.learnSpelling).toBe("Add to Dictionary");
    expect(choices.showSearchWithGoogle).toBe(false);
    expect(choices.showSelectAll).toBe(true);
  });

  it("shows Inspect Element only when running from source", () => {
    expect(contextMenuChoices(true).showInspectElement).toBe(false);
    expect(contextMenuChoices(false).showInspectElement).toBe(true);
  });
});

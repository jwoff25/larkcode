import { afterEach, describe, expect, it } from "vitest";
import { removeScratch, renderMermaidSvg } from "./chat/mermaid-render.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("renderMermaidSvg", () => {
  it("leaves nothing on the page when Mermaid can't parse the diagram", async () => {
    await expect(renderMermaidSvg('flowchart TD\n  A["Browser (React App\n  B --> ', "light")).rejects.toThrow();
    await expect(renderMermaidSvg("", "light")).rejects.toThrow();

    expect(document.body.innerHTML).toBe("");
  });
});

describe("removeScratch", () => {
  it("removes Mermaid's scratch elements for that diagram and nothing else", () => {
    document.body.innerHTML =
      '<div id="dlarkcode-diagram-7"><svg id="larkcode-diagram-7"></svg></div><div id="keep"></div>';

    removeScratch("larkcode-diagram-7");

    expect(document.body.innerHTML).toBe('<div id="keep"></div>');
  });
});

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown, parseBlocks } from "./chat/markdown.js";
import { renderMermaidSvg, sizedSvg, svgDataUrl } from "./chat/mermaid-render.js";

vi.mock("./chat/mermaid-render.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat/mermaid-render.js")>();
  return { ...actual, renderMermaidSvg: vi.fn() };
});

const drawn = vi.mocked(renderMermaidSvg);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>hi</text></svg>';

beforeEach(() => {
  drawn.mockReset();
});

describe("code fences", () => {
  it("keep the fence's language, lower-cased, and what follows it, and leave both off a bare fence", () => {
    expect(parseBlocks("```Mermaid extra\nflowchart LR\n```\n\n```\nplain\n```")).toEqual([
      { kind: "code", text: "flowchart LR", lang: "mermaid", meta: "extra" },
      { kind: "code", text: "plain" },
    ]);
  });
});

describe("Mermaid diagrams", () => {
  it("draw a ```mermaid block as an image, with its source one click away", async () => {
    drawn.mockResolvedValue(SVG);

    render(<Markdown text={"### Figure 1: Parts\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```"} />);

    const image = await screen.findByRole("img", { name: "sequenceDiagram diagram" });
    expect(image.getAttribute("src")).toBe(svgDataUrl(SVG));
    expect(drawn).toHaveBeenCalledWith("sequenceDiagram\n  A->>B: hi", "light");
    expect(screen.getByText("Diagram source")).toBeTruthy();
  });

  it("show the source and the reason when the diagram can't be drawn", async () => {
    drawn.mockRejectedValue(new Error("Parse error on line 2:\n...a -->\n-----^\nExpecting 'NODE_STRING'"));

    render(<Markdown text={"```mermaid\nflowchart LR\n  a -->\n```"} />);

    expect(
      await screen.findByText(/This diagram couldn't be drawn, so its source is shown\. Parse error on line 2\.$/),
    ).toBeTruthy();
    expect(screen.getByText(/a -->/).tagName).toBe("PRE");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("leave other code blocks as code", () => {
    render(<Markdown text={"```ts\nconst a = 1;\n```"} />);

    expect(screen.getByText("const a = 1;").closest("pre")).toBeTruthy();
    expect(drawn).not.toHaveBeenCalled();
  });
});

describe("sizedSvg", () => {
  it("sizes the SVG from its viewBox so it shows at its natural size as an image", () => {
    const out = sizedSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100%" style="max-width: 300px;" viewBox="0 0 299.5 120"/>',
    );
    const root = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    expect(root.getAttribute("width")).toBe("300");
    expect(root.getAttribute("height")).toBe("120");
    expect(root.getAttribute("style")).toBeNull();
  });

  it("returns anything it can't parse unchanged", () => {
    expect(sizedSvg("<svg><unclosed></svg>")).toBe("<svg><unclosed></svg>");
  });
});

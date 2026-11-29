import { describe, expect, it } from "vitest";
import { createShikiHighlighter, languageForFile } from "./highlight.js";

describe("languageForFile", () => {
  it("maps extensions to Shiki languages", () => {
    expect(languageForFile("src/main.ts")).toBe("ts");
    expect(languageForFile("src/sum.mjs")).toBe("javascript");
    expect(languageForFile("App.TSX")).toBe("tsx");
    expect(languageForFile("tool.py")).toBe("python");
    expect(languageForFile("deploy/Dockerfile")).toBe("docker");
  });

  it("has no language for unknown or missing extensions", () => {
    expect(languageForFile("notes.unknownext")).toBeUndefined();
    expect(languageForFile("Makefile.")).toBeUndefined();
    expect(languageForFile("LICENSE")).toBeUndefined();
    expect(languageForFile(".gitignore")).toBeUndefined();
  });
});

describe("createShikiHighlighter", () => {
  it("splits code into coloured tokens per line, keeping the text", async () => {
    const code = "const a = 1;\nexport { a };";

    const lines = await createShikiHighlighter().tokenize(code, "a.ts", "light");

    expect(lines.map((tokens) => tokens.map((t) => t.content).join(""))).toEqual(code.split("\n"));
    expect(lines[0]?.find((t) => t.content === "const")?.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("returns plain lines for files with no language", async () => {
    expect(await createShikiHighlighter().tokenize("a\nb", "LICENSE", "dark")).toEqual([
      [{ content: "a" }],
      [{ content: "b" }],
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { createShikiHighlighter, LINES_PER_TASK, languageForFile, languageFromShebang } from "./highlight.js";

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

describe("languageForFile, beyond plain extensions", () => {
  it("takes any language id or alias Shiki knows, so fences and files in rare languages colour too", () => {
    expect(languageForFile("Program.cs")).toBe("cs");
    expect(languageForFile("main.zig")).toBe("zig");
    expect(languageForFile("schema.prisma")).toBe("prisma");
    expect(languageForFile("snippet.c#")).toBe("c#");
    expect(languageForFile("snippet.golang")).toBe("go");
  });

  it("maps extensions that aren't language names", () => {
    expect(languageForFile("lib/app.ex")).toBe("elixir");
    expect(languageForFile("src/engine.cc")).toBe("cpp");
    expect(languageForFile("Token.sol")).toBe("solidity");
    expect(languageForFile("fix.patch")).toBe("diff");
    expect(languageForFile("icon.svg")).toBe("xml");
  });

  it("knows files by their whole name", () => {
    expect(languageForFile("Makefile")).toBe("make");
    expect(languageForFile("cpp/CMakeLists.txt")).toBe("cmake");
    expect(languageForFile("Gemfile")).toBe("ruby");
    expect(languageForFile("docker/Dockerfile.dev")).toBe("docker");
    expect(languageForFile(".env.local")).toBe("dotenv");
    expect(languageForFile(".zshrc")).toBe("shellscript");
    expect(languageForFile("tsconfig.json")).toBe("jsonc");
  });

  it("falls back to a script's #! line", () => {
    expect(languageForFile("bin/deploy", "#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(languageForFile("bin/build", "#!/bin/bash -e\necho hi")).toBe("shellscript");
    expect(languageForFile("bin/serve", "#!/usr/bin/env -S deno run\n")).toBe("typescript");
    expect(languageForFile("bin/x", "no shebang")).toBeUndefined();
    expect(languageFromShebang("#!/usr/local/bin/node\n")).toBe("javascript");
    expect(languageFromShebang("#!/usr/bin/env unknown-tool\n")).toBeUndefined();
  });
});

describe("createShikiHighlighter", () => {
  it("splits code into coloured tokens per line, keeping the text", async () => {
    const code = "const a = 1;\nexport { a };";

    const highlighter = createShikiHighlighter();
    // Warm up first: Shiki stops tokenizing a line after 500 ms, and on a slow CI runner the first line can spend that
    // long compiling the grammar's regexes, which leaves it as one uncoloured token.
    await highlighter.tokenize(code, "a.ts", "light");
    const lines = await highlighter.tokenize(code, "a.ts", "light");

    expect(lines.map((tokens) => tokens.map((t) => t.content).join(""))).toEqual(code.split("\n"));
    expect(lines[0]?.find((t) => t.content === "const")?.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("lets the window work between the pieces of a long file, and carries a comment over from one to the next", async () => {
    const comment = ["/* starts here", ...Array.from({ length: LINES_PER_TASK + 1 }, (_, i) => `line ${i}`), "ends */"];
    const code = [...comment, "const a = 1;", ""].join("\n");
    const highlighter = createShikiHighlighter();
    await highlighter.tokenize("/* a */ const a = 1;", "a.ts", "light");

    let tasksBetween = 0;
    const timer = setInterval(() => tasksBetween++);
    const lines = await highlighter.tokenize(code, "a.ts", "light").finally(() => clearInterval(timer));

    expect(lines.map((tokens) => tokens.map((t) => t.content).join(""))).toEqual(code.split("\n"));
    expect(lines[LINES_PER_TASK + 1]?.[0]?.color).toBe(lines[0]?.[0]?.color);
    expect(lines[LINES_PER_TASK + 3]?.find((t) => t.content === "const")?.color).not.toBe(lines[0]?.[0]?.color);
    expect(tasksBetween).toBeGreaterThan(0);
  });

  it("colours an extensionless script from its #! line", async () => {
    const code = "#!/usr/bin/env python3\ndef main():\n    return 1";
    const highlighter = createShikiHighlighter();
    await highlighter.tokenize(code, "bin/tool", "dark");
    const lines = await highlighter.tokenize(code, "bin/tool", "dark");

    expect(lines[1]?.find((t) => t.content === "def")?.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("returns plain lines for files with no language", async () => {
    expect(await createShikiHighlighter().tokenize("a\nb", "LICENSE", "dark")).toEqual([
      [{ content: "a" }],
      [{ content: "b" }],
    ]);
  });
});

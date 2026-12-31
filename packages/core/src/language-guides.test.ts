import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { LANGUAGE_GUIDE_FILES } from "./language-guides.generated.js";
import {
  aboutLanguages,
  chunkLanguages,
  languagesOfFiles,
  languagesOfText,
  MAX_LANGUAGE_GUIDES,
  renderLanguageGuides,
  taskLanguages,
} from "./language-guides.js";
import { techStackOf } from "./project-guidance.js";

/** Every request in a language pays for its guide. */
const MAX_GUIDE_CHARS = 3_000;

describe("the language guides", () => {
  it("are compiled from language-guides/ (run scripts/generate-language-guides.mjs after editing them)", async () => {
    const folder = join(import.meta.dirname, "..", "language-guides");
    const names = (await readdir(folder)).filter((name) => name.endsWith(".md") && name !== "README.md").sort();
    const onDisk = await Promise.all(
      names.map(async (name) => [name.replace(/\.md$/, ""), await readFile(join(folder, name), "utf8")]),
    );

    expect(LANGUAGE_GUIDE_FILES).toEqual(Object.fromEntries(onDisk));
  });

  it.each(Object.entries(LANGUAGE_GUIDE_FILES))("%s is short and says how to run, test and document", (_id, guide) => {
    expect(guide.length).toBeLessThan(MAX_GUIDE_CHARS);
    expect(guide).toMatch(/^# \S/);
    expect(guide).toContain("\nCommands\n");
    expect(guide).toContain("\nWatch out for\n");
  });
});

describe("languagesOfFiles", () => {
  it.each([
    ["src/app.tsx", "javascript"],
    ["package.json", "javascript"],
    ["app/main.py", "python"],
    ["go.mod", "go"],
    ["src/main.rs", "rust"],
    ["src/main/java/a/Order.java", "java"],
    ["app/src/Main.kt", "kotlin"],
    ["Shop/Shop.csproj", "csharp"],
    ["include/walls.h", "cpp"],
    ["Sources/App/App.swift", "swift"],
    ["Gemfile", "ruby"],
    ["src/Order.php", "php"],
    ["lib/main.dart", "dart"],
    ["lib/shop/cart.ex", "elixir"],
    ["scripts/deploy.sh", "shell"],
    ["db/schema.sql", "sql"],
  ])("knows %s", (path, language) => {
    expect(languagesOfFiles([path])).toEqual([language]);
  });

  it("knows no language for settings, documents, and a Gradle script, which Java projects have too", () => {
    expect(languagesOfFiles(["README.md", "Dockerfile", "config.yaml", "build.gradle.kts"])).toEqual([]);
  });

  it("leaves out what is only a small part of the project", () => {
    const code = Array.from({ length: 30 }, (_, i) => `src/part${i}.rs`);
    expect(languagesOfFiles([...code, "scripts/release.sh"], 0.1)).toEqual(["rust"]);
  });
});

describe("languagesOfText", () => {
  it.each([
    ["a simple 2D engine in rust", ["rust"]],
    ["Go", ["go"]],
    ["Go 1.26", ["go"]],
    ["write a go service that resizes images", ["go"]],
    ["a Next.js shop with Postgres", ["javascript", "sql"]],
    ["C# with ASP.NET", ["csharp"]],
    ["a C++ parser", ["cpp"]],
    ["an iPhone app in SwiftUI", ["swift"]],
    ["a FastAPI backend and a Flutter app", ["python", "dart"]],
    ["JavaScript", ["javascript"]],
  ])("finds the languages of %j", (text, languages) => {
    expect(languagesOfText(text)).toEqual(languages);
  });

  it.each([
    "let people go to the next page and react to events",
    "a swift checkout with express shipping",
    "track the cargo of a rust removal company",
    "a graph where each Node has edges",
    "mail me at info@example.net",
  ])("finds none in %j", (text) => {
    expect(languagesOfText(text)).toEqual([]);
  });
});

describe("techStackOf", () => {
  it("has an existing project's unchanged stack as well as what the work adds, also from an older HLD", () => {
    const techStack = [{ area: "Cache", choice: "Redis", reason: "Shared." }];
    expect(techStackOf({ existingStack: "Go with SQLite.", techStack })).toEqual(["Go with SQLite.", "Redis"]);
    expect(techStackOf({ techStack })).toEqual(["Redis"]);
  });
});

describe("taskLanguages", () => {
  const none = { request: "", techStack: [], planned: [], project: [] };

  it("goes by the request, the tech stack and the project before there is a plan", () => {
    expect(taskLanguages({ ...none, request: "an engine in Rust" })).toEqual(["rust"]);
    expect(taskLanguages({ ...none, request: "an engine", techStack: ["Rust", "Macroquad"] })).toEqual(["rust"]);
    expect(taskLanguages({ ...none, request: "add a filter", project: ["app/main.py"] })).toEqual(["python"]);
  });

  it("goes by the plan's files once there are any, whatever else the project holds", () => {
    const signs = { ...none, planned: ["api/main.go"], project: ["web/app.tsx", "api/main.go"] };
    expect(taskLanguages(signs)).toEqual(["go"]);
    expect(taskLanguages({ ...signs, techStack: ["Go", "SQLite"] })).toEqual(["go", "sql"]);
  });

  it("keeps to the most guides one request carries", () => {
    const project = ["a.py", "b.go", "c.rs", "d.java", "e.rb", "f.php"];
    expect(taskLanguages({ ...none, project })).toHaveLength(MAX_LANGUAGE_GUIDES);
  });
});

describe("chunkLanguages", () => {
  const chunk = { title: "List the orders", intent: "Shows them.", files: ["web/orders.tsx"] };

  it("goes by the chunk's own files", () => {
    expect(chunkLanguages(chunk)).toEqual(["javascript"]);
    expect(chunkLanguages({ ...chunk, intent: "Calls the Python API." })).toEqual(["javascript"]);
  });

  it("adds SQL when the chunk's words name a database, as queries sit in other languages' files", () => {
    expect(chunkLanguages({ ...chunk, intent: "Reads them from SQLite." })).toEqual(["javascript", "sql"]);
  });

  it("leaves it to the task when the files don't tell", () => {
    expect(chunkLanguages({ ...chunk, files: [] })).toBeUndefined();
    expect(chunkLanguages({ ...chunk, files: ["README.md"] })).toBeUndefined();
  });
});

describe("renderLanguageGuides", () => {
  it("gives the guides asked for and no other, after saying that the project comes first", () => {
    const text = renderLanguageGuides(["rust", "klingon"]) ?? "";
    expect(text).toContain("follow the project");
    expect(text).toContain("## Rust\n");
    expect(text).not.toContain("## Go\n");
  });

  it("gives nothing without a language", () => {
    expect(renderLanguageGuides([])).toBeUndefined();
    expect(renderLanguageGuides(["klingon"])).toBeUndefined();
  });
});

describe("aboutLanguages", () => {
  it("tells each request's languages, and leaves the provider alone when they aren't known", async () => {
    const { provider, requests } = scriptedProvider(["one"]);
    await aboutLanguages(provider, ["go"]).generateText({ system: "S", messages: [{ role: "user", content: "hi" }] });

    expect(requests[0]?.languages).toEqual(["go"]);
    expect(aboutLanguages(provider, undefined)).toBe(provider);
  });
});

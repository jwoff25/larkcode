import { describe, expect, it } from "vitest";
import { formatCode, guessLanguage, tidyCode } from "./code-format.js";

describe("tidyCode", () => {
  it("drops the shared indent, trailing spaces, outer blank lines and runs of blank lines", () => {
    const code = "\n\n    function f() {   \n      return 1;\n    }\n\n\n\n    f();\n\n";
    expect(tidyCode(code)).toBe("function f() {\n  return 1;\n}\n\nf();");
  });

  it("turns tabs in indents into spaces and CRLF into LF", () => {
    expect(tidyCode("if (a) {\r\n\treturn b;\r\n}")).toBe("if (a) {\n    return b;\n}");
  });

  it("re-indents brace code whose indents were all lost, without moving any line", () => {
    const flat = "function sum(xs) {\nlet total = 0;\nfor (const x of xs) {\ntotal += x;\n}\nreturn total;\n}";
    expect(tidyCode(flat, "js", { keepLines: true })).toBe(
      "function sum(xs) {\n  let total = 0;\n  for (const x of xs) {\n    total += x;\n  }\n  return total;\n}",
    );
  });

  it("ignores brackets inside strings and comments when re-indenting", () => {
    const flat = 'if (a) {\nlog("}{");\n// { not a block\nb();\n}';
    expect(tidyCode(flat, "ts")).toBe('if (a) {\n  log("}{");\n  // { not a block\n  b();\n}');
  });

  it("leaves Python's indentation alone, since it means something there", () => {
    expect(tidyCode("def f():\nreturn 1\nf()", "python")).toBe("def f():\nreturn 1\nf()");
  });

  it("lays out a one-line JSON value over lines, but keeps a short one as written", () => {
    expect(tidyCode('{"name":"Ada","roles":["admin","dev"],"active":true,"age":36}', "json")).toBe(
      '{\n  "name": "Ada",\n  "roles": [\n    "admin",\n    "dev"\n  ],\n  "active": true,\n  "age": 36\n}',
    );
    expect(tidyCode('{"a":1}')).toBe('{"a":1}');
  });

  it("keeps blank lines at the start and in the middle with keepLines, so line numbers stay right", () => {
    expect(tidyCode("\nconst a = 1;\n\n\n\nb();\n\n", "js", { keepLines: true })).toBe("\nconst a = 1;\n\n\n\nb();");
  });
});

describe("tidyCode on shell commands", () => {
  it("wraps a long command before its options, never inside quotes", () => {
    const curl =
      'curl -X POST localhost:3000/total -H \'Content-Type: application/json\' -d \'{"items": [1, 2, 3], "note": "a -b c"}\'';
    expect(tidyCode(curl, "bash")).toBe(
      [
        "curl -X POST localhost:3000/total \\",
        "  -H 'Content-Type: application/json' \\",
        '  -d \'{"items": [1, 2, 3], "note": "a -b c"}\'',
      ].join("\n"),
    );
  });

  it("leaves short commands and ones already wrapped alone", () => {
    expect(tidyCode("npm test -- total", "bash")).toBe("npm test -- total");
    const wrapped = "docker run --rm -it -v $(pwd):/app -w /app node:22 npm test -- --reporter verbose \\\n  --watch";
    expect(tidyCode(wrapped, "sh")).toBe(wrapped);
  });
});

describe("formatCode", () => {
  it("keeps a JSON object on one line when it was written on one and fits, and spreads a long one", async () => {
    await expect(formatCode('{"total":6.5,"currency":"EUR"}', "json")).resolves.toBe(
      '{ "total": 6.5, "currency": "EUR" }',
    );
    await expect(
      formatCode('{"items":[{"id":1,"price":2.5},{"id":2,"price":4}],"currency":"EUR","customer":"ada"}', "json"),
    ).resolves.toBe(
      '{\n  "items": [\n    { "id": 1, "price": 2.5 },\n    { "id": 2, "price": 4 }\n  ],\n  "currency": "EUR",\n  "customer": "ada"\n}',
    );
  });

  it("spreads JavaScript squeezed onto one line over lines, keeping its quotes", async () => {
    const code = "function greet(name){if(!name){return 'nobody';}return 'hi '+name;}";
    await expect(formatCode(code, "js")).resolves.toBe(
      "function greet(name) {\n  if (!name) {\n    return 'nobody';\n  }\n  return 'hi ' + name;\n}",
    );
  });

  it("leaves out semicolons when the snippet's statements have none", async () => {
    await expect(formatCode("const a = 1\nconst b = {x:a}", "js")).resolves.toBe("const a = 1\nconst b = { x: a }");
  });

  it("lays out TypeScript and CSS", async () => {
    await expect(formatCode("interface P{x:number;y:number}", "ts")).resolves.toBe(
      "interface P {\n  x: number;\n  y: number;\n}",
    );
    await expect(formatCode("a{color:red;margin:0 auto}", "css")).resolves.toBe(
      "a {\n  color: red;\n  margin: 0 auto;\n}",
    );
  });

  it("falls back to the tidied code when the snippet doesn't parse", async () => {
    await expect(formatCode("  return a +\n", "js")).resolves.toBe("return a +");
  });

  it("never reflows several lines with keepLines, and leaves unknown languages tidied", async () => {
    const lines = "const a = {b:1,\nc:2};";
    await expect(formatCode(lines, "js", { keepLines: true })).resolves.toBe(lines);
    await expect(formatCode("  fn main() {}  ", "rust")).resolves.toBe("fn main() {}");
  });

  it("formats an unlabelled snippet whose language is plain from its shape", async () => {
    await expect(formatCode("const x={a:1,b:[1,2]};")).resolves.toBe("const x = { a: 1, b: [1, 2] };");
  });
});

describe("guessLanguage", () => {
  it("knows JSON, JavaScript and TypeScript by their shape, and nothing else", () => {
    expect(guessLanguage('[{"a": 1}]')).toBe("json");
    expect(guessLanguage("const x = 1;")).toBe("javascript");
    expect(guessLanguage("const x: number = 1;")).toBe("typescript");
    expect(guessLanguage("SELECT * FROM users;")).toBeUndefined();
  });
});

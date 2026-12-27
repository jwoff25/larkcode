import { describe, expect, it } from "vitest";
import { relevantFiles } from "./relevant-files.js";

const PROJECT: Record<string, string> = {
  "README.md": "# Shop",
  "package.json": '{ "scripts": { "dev": "tsx src/server.ts" } }',
  "src/server.ts": 'import { api } from "./routes/api.js";\napi();',
  "src/routes/api.ts": 'import { total } from "../cart/total.js";\nexport const api = () => total([]);',
  "src/cart/total.ts": 'import { money } from "../format";\nexport const total = (lines) => money(lines.length);',
  "src/cart/total.test.ts": 'import { total } from "./total.js";\nit("adds up", () => total([1]));',
  "src/format/index.ts": "export const money = (n) => `$${n}`;",
  "src/login/session.ts": "export const session = { user: null };",
  "src/login/password.ts": "export const hash = (secret) => secret;",
};

const files = (project = PROJECT) => Object.entries(project).map(([path, content]) => ({ path, content }));

describe("relevantFiles", () => {
  it("puts a listed file first, then what it loads and what loads it, and leaves unrelated files out", () => {
    const found = relevantFiles(files(), { text: "", files: ["src/cart/total.ts"] });

    expect(found.slice(0, 2)).toEqual(["src/cart/total.ts", "src/format/index.ts"]);
    expect(found).toEqual(expect.arrayContaining(["src/routes/api.ts", "src/cart/total.test.ts", "package.json"]));
    expect(found).not.toContain("src/login/session.ts");
    expect(found).not.toContain("src/login/password.ts");
  });

  it.each(["Why does src/login/password.ts not salt?", "Look at password.ts."])("finds a file named in: %s", (text) => {
    expect(relevantFiles(files(), { text })[0]).toBe("src/login/password.ts");
  });

  it("matches the request's words with names in the code, whatever their case or plural", () => {
    const project = {
      "a.ts": "export const x = 1;",
      "b.ts": "export function sendInvoiceEmail() {}",
      "c.ts": "export const y = 2;",
    };
    expect(relevantFiles(files(project), { text: "The invoices never arrive" })).toEqual(["b.ts"]);
  });

  it("lets the background say what a short follow-up is about, behind the request itself", () => {
    const background = "User: change the session user";
    expect(relevantFiles(files(), { text: "now undo it", background })[0]).toBe("src/login/session.ts");
    expect(relevantFiles(files(), { text: "see password.ts", background })[0]).toBe("src/login/password.ts");
  });

  it("falls back on the files that say what the project is", () => {
    expect(relevantFiles(files(), { text: "What does this do?" })).toEqual([
      "package.json",
      "src/server.ts",
      "README.md",
    ]);
  });

  it("handles an empty project and an empty request", () => {
    expect(relevantFiles([], { text: "anything" })).toEqual([]);
    expect(relevantFiles(files({ "a.ts": "x" }), { text: "" })).toEqual([]);
  });
});

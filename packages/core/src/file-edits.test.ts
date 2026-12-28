import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  applyEdits,
  type FileChange,
  FileChangeSchema,
  resolveChange,
  runFilesRole,
  withOmittedFiles,
} from "./file-edits.js";
import type { RolePrompt } from "./roles.js";

const FILE = "const a = 1;\nconst b = 2;\nconst c = 2;\n";

describe("FileChangeSchema", () => {
  const isValid = (change: object) => FileChangeSchema.safeParse({ path: "src/a.ts", ...change }).success;

  it("takes edits or whole content, but not both and not neither", () => {
    expect(isValid({ content: "" })).toBe(true);
    expect(isValid({ edits: [] })).toBe(true);
    expect(isValid({ edits: [{ find: "a", replace: "" }] })).toBe(true);
    expect(isValid({})).toBe(false);
    expect(isValid({ content: "x", edits: [{ find: "a", replace: "b" }] })).toBe(false);
    expect(isValid({ edits: [{ find: "", replace: "b" }] })).toBe(false);
  });

  it("accepts a reply that fills in the field it doesn't use with null or an empty list", () => {
    expect(isValid({ content: null, edits: [{ find: "a", replace: "b" }] })).toBe(true);
    expect(isValid({ content: "x", edits: null })).toBe(true);
    expect(isValid({ content: "x", edits: [] })).toBe(true);
  });
});

describe("applyEdits", () => {
  it("applies edits in order, each to what the ones before left", () => {
    const edits = [
      { find: "a = 1", replace: "a = 10" },
      { find: "a = 10;\nconst b = 2;", replace: "a = 11;" },
    ];
    expect(applyEdits(FILE, edits)).toEqual({ ok: true, content: "const a = 11;\nconst c = 2;\n" });
  });

  it("puts a replacement in as written, dollar signs and all", () => {
    expect(applyEdits(FILE, [{ find: "a = 1", replace: "a = '$&$1'" }])).toMatchObject({
      content: expect.stringContaining("const a = '$&$1';"),
    });
  });

  it("refuses text that is missing or appears more than once, overlaps included", () => {
    expect(applyEdits(FILE, [{ find: "const d", replace: "" }])).toMatchObject({
      problem: expect.stringMatching(/^edit 1's find text isn't in the file: "const d"/),
    });
    expect(applyEdits(FILE, [{ find: "= 2;", replace: "= 3;" }])).toMatchObject({
      problem: expect.stringContaining("appears more than once"),
    });
    expect(applyEdits("aaa", [{ find: "aa", replace: "b" }]).ok).toBe(false);
  });

  it("matches plain line endings in a file with Windows ones, and keeps the file's own", () => {
    expect(applyEdits("a\r\nb\r\nc\r\n", [{ find: "a\nb", replace: "x\ny\nz" }])).toEqual({
      ok: true,
      content: "x\r\ny\r\nz\r\nc\r\n",
    });
  });
});

describe("resolveChange", () => {
  it("needs whole content for a file that doesn't exist", () => {
    expect(resolveChange({ path: "a", edits: [] }, undefined).ok).toBe(false);
    expect(resolveChange({ path: "a", content: "x" }, undefined)).toEqual({ ok: true, content: "x" });
  });
});

describe("runFilesRole", () => {
  const prompt: RolePrompt<string, { note: string; files: FileChange[] }> = {
    role: "chunker",
    name: "chunk_code",
    system: "Write code.",
    schema: z.strictObject({ note: z.string(), files: z.array(FileChangeSchema) }),
    render: (input) => [{ role: "user", content: input }],
  };
  const run = async (...replies: object[]) => {
    const chunker = scriptedProvider(replies.map((reply) => JSON.stringify(reply)));
    const contents: Record<string, string> = { "a.ts": FILE, "b.ts": "b\n" };
    const result = await runFilesRole(chunker.provider, prompt, "Go", { readCurrent: async (path) => contents[path] });
    return { result, requests: chunker.requests };
  };
  const good = { path: "b.ts", edits: [{ find: "b", replace: "B" }] };
  const misquoted = { path: "a.ts", edits: [{ find: "const a  = 1", replace: "const a = 5" }] };

  it("returns whole files from edits in one call", async () => {
    const { result, requests } = await run({ note: "n", files: [good, { path: "new.ts", content: "new\n" }] });

    expect(result).toEqual({
      note: "n",
      files: [
        { path: "b.ts", content: "B\n" },
        { path: "new.ts", content: "new\n" },
      ],
    });
    expect(requests).toHaveLength(1);
  });

  it("asks again for only the edits that don't match, and keeps the others in the same file", async () => {
    const fits = { find: FILE.split("\n")[0] ?? "", replace: "// first" };
    const { result, requests } = await run(
      { note: "first", files: [{ path: "a.ts", edits: [fits, ...misquoted.edits] }] },
      { note: "second", files: [{ path: "a.ts", edits: [] }] },
    );

    expect(result.files).toEqual([{ path: "a.ts", content: FILE.replace(fits.find, "// first") }]);
    const correction = requests[1]?.messages.at(-1)?.content;
    expect(correction).toContain("a.ts: edit 2's find text isn't in the file");
    expect(correction).not.toContain("edit 1's");
    // The file as it is with the edit that fit.
    expect(correction).toContain('<file path="a.ts">\n// first');
  });

  it("takes the whole file instead, and shows only the file whose edits don't match", async () => {
    const { result, requests } = await run(
      { note: "first", files: [good, misquoted] },
      { note: "second", files: [{ path: "a.ts", content: "whole\n" }] },
    );

    expect(result).toEqual({
      note: "first",
      files: [
        { path: "b.ts", content: "B\n" },
        { path: "a.ts", content: "whole\n" },
      ],
    });
    const correction = requests[1]?.messages.at(-1)?.content;
    expect(correction).toContain("a.ts: edit 1's find text isn't in the file");
    expect(correction).toContain(`<file path="a.ts">\n${FILE}`);
    expect(correction).not.toContain('<file path="b.ts">');
  });

  it("keeps asking while the correction doesn't apply either, then gives up with an error", async () => {
    const again = { note: "n", files: [misquoted] };
    const { result, requests } = await run(again, again, { note: "n", files: [{ path: "a.ts", content: "whole\n" }] });
    expect(result.files).toEqual([{ path: "a.ts", content: "whole\n" }]);
    expect(requests[2]?.messages.at(-1)?.content).toContain("or send the full content");

    await expect(run(again, again, again, again)).rejects.toThrow(/The chunker model failed/);
  });
});

describe("withOmittedFiles", () => {
  const file = (path: string, content = path) => ({ path, content });

  it("keeps what the attempt before wrote and deleted, unless the fix changes it", () => {
    const previous = { files: [file("a"), file("b"), file("c")], deleted: ["old", "back"] };
    expect(withOmittedFiles({ files: [file("a", "fixed"), file("back")], deleted: ["c"] }, previous)).toEqual({
      files: [file("a", "fixed"), file("back"), file("b")],
      deleted: ["old", "c"],
    });
  });

  it("returns a fix that leaves nothing out as it is", () => {
    const fix = { files: [file("a")] };
    expect(withOmittedFiles(fix, { files: [file("a", "old")] })).toBe(fix);
  });
});

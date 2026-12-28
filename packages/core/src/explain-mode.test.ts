import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { listBrowsableFiles, readBrowsableFile } from "./code-browser.js";
import { LarkCodeError } from "./errors.js";
import { explainMessage } from "./explain-mode.js";
import { initHarness } from "./init.js";
import { PermissionStore } from "./permissions.js";
import { setChatMode } from "./read-only.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const MAIN = 'export function greet(name) {\n  return "Hello, " + name;\n}\n';

async function project(): Promise<string> {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  await initHarness(root);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/main.mjs"), MAIN);
  return root;
}

const explainerOnly = (replies: unknown[], options?: { maxContext: number }) => {
  const explainer = scriptedProvider(
    replies.map((r) => JSON.stringify(r)),
    options,
  );
  return { explainer, providerFor: (_role: Role) => explainer.provider };
};

describe("explainMessage", () => {
  it("answers from the numbered project files and saves its notes on the code as margin notes", async () => {
    const root = await project();
    await setChatMode(new HarnessStore(root), "explain");
    const { explainer, providerFor } = explainerOnly([
      {
        reply: "`greet` joins a greeting and the name.",
        notes: [
          { file: "src/main.mjs", range: { startLine: 1, endLine: 3 }, kind: "block", text: "Returns a greeting." },
        ],
      },
    ]);

    const result = await explainMessage(root, "What does greet do?", { providerFor });

    expect(result.answer.reply).toContain("joins a greeting");
    expect(result.notes.saved).toEqual([
      expect.objectContaining({ file: "src/main.mjs", source: "explain", text: "Returns a greeting." }),
    ]);
    const request = explainer.requests[0];
    expect(request?.system).toContain("strictly read-only");
    const prompt = request?.messages[0]?.content ?? "";
    expect(prompt).toContain('<file path="src/main.mjs">\n1 | export function greet(name) {');
    expect(prompt).toContain("No spec has been written yet.");
    expect(prompt).toContain("The user's message:\nWhat does greet do?");
    // The project itself is untouched.
    expect(await readFile(join(root, "src/main.mjs"), "utf8")).toBe(MAIN);
  });

  it("retries when a note points outside the files it was shown", async () => {
    const root = await project();
    const { explainer, providerFor } = explainerOnly([
      { reply: "x", notes: [{ file: "src/main.mjs", range: { startLine: 2, endLine: 9 }, kind: "line", text: "x" }] },
      { reply: "x", notes: [{ file: "nope.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "x" }] },
      { reply: "The spec isn't written yet.", notes: [] },
    ]);

    const result = await explainMessage(root, "What is the plan?", { providerFor });

    expect(result.notes).toEqual({ saved: [], skipped: 0 });
    expect(explainer.requests).toHaveLength(3);
  });
});

describe("explainMessage in a larger project", () => {
  it("leaves unrelated files out, and takes notes on one the model read", async () => {
    const root = await project();
    await writeFile(join(root, "src/billing.mjs"), `export const invoices = 1;\n${"// ledger entry\n".repeat(3_000)}`);
    const { explainer, providerFor } = explainerOnly(
      [
        { reply: "Looking.", notes: [], tools: [{ tool: "read", path: "src/billing.mjs", command: [] }] },
        {
          reply: "It holds the invoices.",
          notes: [
            { file: "src/billing.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "The invoices." },
          ],
        },
      ],
      { maxContext: 128_000 },
    );
    const permissions = new PermissionStore(join(await tempDir(), "permissions.json"));

    const result = await explainMessage(root, "What does greet do?", {
      providerFor,
      tools: { permissions, home: await tempDir(), env: {} },
    });

    const first = explainer.requests[0]?.messages[0]?.content ?? "";
    expect(first).toContain('<file path="src/main.mjs">');
    expect(first).toContain("src/billing.mjs");
    expect(first).not.toContain("export const invoices");
    expect(explainer.requests[1]?.messages[0]?.content).toContain("1 | export const invoices = 1;");
    expect(result.notes.saved).toEqual([expect.objectContaining({ file: "src/billing.mjs" })]);
  });
});

describe("code browser", () => {
  it("lists project files with note counts, without LarkCode's state, and env files with their values hidden", async () => {
    const root = await project();
    await writeFile(join(root, ".env"), "SECRET=1\n");
    const { providerFor } = explainerOnly([
      {
        reply: "x",
        notes: [
          { file: "src/main.mjs", range: { startLine: 2, endLine: 2 }, kind: "line", text: "String concatenation." },
        ],
      },
    ]);
    await explainMessage(root, "Explain greet", { providerFor });

    expect(await listBrowsableFiles(root)).toEqual([
      { path: ".env", noteCount: 0 },
      { path: ".gitignore", noteCount: 0 },
      { path: "README.md", noteCount: 0 },
      { path: "src/main.mjs", noteCount: 1 },
    ]);
    expect(await readBrowsableFile(root, ".env")).toMatchObject({ content: "SECRET=<hidden>\n" });
    const file = await readBrowsableFile(root, "src/main.mjs");
    expect(file).toMatchObject({
      path: "src/main.mjs",
      content: MAIN,
      notes: [{ range: { startLine: 2, endLine: 2 } }],
    });
    for (const path of [".harness/config.json", "../outside.txt"]) {
      await expect(readBrowsableFile(root, path), path).rejects.toBeInstanceOf(LarkCodeError);
    }
  });

  // Creating symbolic links on Windows needs admin rights or developer mode, which CI runners don't have.
  it.skipIf(process.platform === "win32")(
    "never lists or reads a symbolic link, which could point anywhere",
    async () => {
      const root = await project();
      const outside = await tempDir();
      await writeFile(join(outside, "secret.txt"), "secret\n");
      await symlink(join(outside, "secret.txt"), join(root, "link.txt"));

      expect((await listBrowsableFiles(root)).map((f) => f.path)).not.toContain("link.txt");
      await expect(readBrowsableFile(root, "link.txt")).rejects.toBeInstanceOf(LarkCodeError);
    },
  );

  it("shows no text for binary files", async () => {
    const root = await project();
    await writeFile(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    expect(await readBrowsableFile(root, "logo.png")).toEqual({
      path: "logo.png",
      content: null,
      notes: [],
      summary: null,
    });
  });
});

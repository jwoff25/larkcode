import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { type AnswerKeyEvent, AnswerKeyOutputSchema, answerKeyPrompt, writeAnswerKey } from "./answer-key.js";
import { CheckWorktree } from "./checks.js";
import { GitHelper } from "./git.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const file = (path: string) => ({ path, content: "x" });

describe("AnswerKeyOutputSchema", () => {
  it("accepts unique writable files", () => {
    expect(AnswerKeyOutputSchema.safeParse({ files: [file("src/a.ts"), file("test/a.test.ts")] }).success).toBe(true);
    expect(AnswerKeyOutputSchema.safeParse({ files: [file(".env"), file(".env.example")] }).success).toBe(true);
  });

  it.each([
    ["no files", []],
    ["a duplicate path", [file("a.ts"), file("a.ts")]],
    ["a file in .harness/", [file(".harness/plan.json")]],
    ["a file in .git/", [file(".git/hooks/pre-commit")]],
    ["a path outside the project", [file("../x.ts")]],
  ])("rejects %s", (_name, files) => {
    expect(AnswerKeyOutputSchema.safeParse({ files }).success).toBe(false);
  });
});

describe("answerKeyPrompt", () => {
  const input = { spec: "# Spec", project: "The project is empty: no files yet.", checks: { test: ["npm", "test"] } };

  it("sends the spec, the project and the check commands", () => {
    expect(answerKeyPrompt.render(input)).toEqual([
      {
        role: "user",
        content:
          'Approved spec:\n# Spec\n\nThe project is empty: no files yet.\n\nCheck commands: {"test":["npm","test"]}',
      },
    ]);
  });

  it("on a retry, replays the failed files and the failure", () => {
    const messages = answerKeyPrompt.render({
      ...input,
      failure: { files: [file("a.ts")], problem: "The test command failed." },
    });
    expect(messages.slice(1)).toEqual([
      { role: "assistant", content: '<file path="a.ts">\nx\n</file>' },
      {
        role: "user",
        content:
          "Those files failed a check.\nThe test command failed.\n\nFix the problem and return only the files you change to do it. The others stay as they are above, and so do the parts of a file you leave alone.",
      },
    ]);
  });
});

describe("writeAnswerKey", () => {
  async function write(build: string, answers: object[]) {
    const root = await makeRepoWithCommit(await tempDir());
    const gitHelper = new GitHelper(root);
    const worktree = new CheckWorktree(gitHelper, {
      checks: { build: [process.execPath, "-e", build] },
      env: { PATH: process.env.PATH ?? "" },
    });
    const planner = scriptedProvider(answers.map((answer) => JSON.stringify(answer)));
    const notes: string[] = [];
    const events: AnswerKeyEvent[] = [];
    try {
      const result = await withActivity(
        (activity: Activity) => {
          notes.push(activity.message);
        },
        () =>
          writeAnswerKey({
            planner: planner.provider,
            git: gitHelper,
            worktree,
            baseSha: git(root, "rev-parse", "HEAD"),
            input: { spec: "# Spec", project: "(empty)", checks: undefined },
            latestVersion: async (_registry, name) => (name === "next" ? "16.5.3" : undefined),
            onProgress: (e) => events.push(e),
          }),
      );
      return { root, result, planner, notes, events };
    } finally {
      await worktree.dispose();
    }
  }

  it("sends an answer key that adds an old major version back once, before any check", async () => {
    const old = { path: "package.json", content: '{ "dependencies": { "next": "^15.1.0" } }\n' };
    const current = { path: "package.json", content: '{ "dependencies": { "next": "^16.5.3" } }\n' };
    const { root, result, planner, notes } = await write("process.exit(0)", [{ files: [old] }, { files: [current] }]);

    expect(planner.requests).toHaveLength(2);
    expect(planner.requests[1]?.messages.at(-1)?.content).toContain("next ^15.1.0 (newest 16.5.3)");
    expect(notes.join("\n")).toContain("The answer key adds older releases than the current ones");
    expect(git(root, "show", `${result.sha}:package.json`)).toContain("^16.5.3");
  });

  it("has only what changes sent back after a failed check, as small edits", async () => {
    const build = "process.exit(require('fs').readFileSync('a.txt', 'utf8').includes('right') ? 0 : 1)";
    const { root, result, planner } = await write(build, [
      { files: [{ path: "a.txt", content: "one\nwrong\n" }, file("b.txt"), { path: "README.md", edits: [] }] },
      { files: [{ path: "a.txt", edits: [{ find: "wrong", replace: "right" }] }] },
    ]);

    expect(planner.requests).toHaveLength(2);
    expect(git(root, "show", `${result.sha}:a.txt`)).toBe("one\nright");
    expect(result.files.map((f) => f.path).sort()).toEqual(["README.md", "a.txt", "b.txt"]);
  });

  it("stops asking for fixes when the same package keeps crashing, and keeps the answer key", async () => {
    const counter = join(await tempDir(), "runs");
    const crash =
      "const fs = require('fs'); " +
      `const f = ${JSON.stringify(counter)}; fs.writeFileSync(f, String((fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1)); ` +
      'console.error("TypeError: x is not a function\\n    at /w/node_modules/left-pad/index.js:1:2"); process.exit(1);';
    const answer = { files: [{ path: "src/a.mjs", content: "export const a = 1;\n" }] };
    const { result, planner, events } = await write(crash, [answer, answer, answer]);

    // Two answers, not three: the same crash after a fix means the code isn't at fault.
    expect(planner.requests).toHaveLength(2);
    expect(planner.requests[1]?.messages.at(-1)?.content).toContain("inside the package left-pad");
    expect(result.checks.build).toBe("failed");
    expect(events.at(-1)).toMatchObject({
      type: "answer-key-unchecked",
      message: expect.stringContaining("Rewriting the code didn't change it, so LarkCode stopped."),
    });
  });
});

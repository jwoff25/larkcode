import { describe, expect, it } from "vitest";
import { AnswerKeyOutputSchema, answerKeyPrompt } from "./answer-key.js";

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
          "Those files failed a check.\nThe test command failed.\n\nFix the problem and return the complete set of files again.",
      },
    ]);
  });
});

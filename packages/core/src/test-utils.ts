import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";

/** A fresh temp directory per call, removed after the test. */
export function useTempDirs(): () => Promise<string> {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
  });
  return async () => {
    const dir = await mkdtemp(join(tmpdir(), "larkcode-"));
    dirs.push(dir);
    return dir;
  };
}

/** Runs git synchronously in `cwd` and returns stdout without the trailing newline. Test-only. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

/** Turns `root` into a repository with a configured identity and one commit containing README.md. */
export async function makeRepoWithCommit(root: string): Promise<string> {
  git(root, "init", "--quiet");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.com");
  await writeFile(join(root, "README.md"), "# demo\n");
  git(root, "add", "README.md");
  git(root, "commit", "--quiet", "-m", "first");
  return root;
}

/** A spec draft as the planner would return it, with checks that run `node` scripts from the project. */
export function specDraftFixture(checks: Record<string, string[]> = {}): Record<string, unknown> {
  return {
    title: "Word counter",
    goal: "Count the words in a file.",
    design: "- `src/count.mjs` exports `countWords(text)`. Figure 1 shows the parts; Figure 2 the command's flow.",
    diagrams: [
      {
        kind: "architecture",
        title: "Word counter parts",
        caption: "The CLI reads the file and passes its text to countWords.",
        mermaid: 'flowchart LR\n  cli["CLI"] -->|file text| count["countWords"]',
      },
      {
        kind: "sequence",
        title: "Counting a file",
        caption: "The user runs the command and gets a count.",
        mermaid: "sequenceDiagram\n  actor User\n  User->>CLI: count words.txt\n  CLI-->>User: 42",
      },
    ],
    assumptions: ["Words are separated by whitespace."],
    outOfScope: ["Unicode word boundaries"],
    decisions: [{ decision: "No dependencies", reason: "The task is small." }],
    checks,
  };
}

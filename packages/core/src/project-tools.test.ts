import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type Activity, withActivity } from "./activity.js";
import { GitHelper } from "./git.js";
import {
  commitExplorer,
  commitSource,
  MAX_EXPLORE_ROUNDS,
  ProjectExplorer,
  type ProjectToolCall,
  snapshotExplorer,
  workingTreeSource,
} from "./project-tools.js";
import { type RolePrompt, runRole } from "./roles.js";
import { MAX_SNAPSHOT_FILE_BYTES } from "./snapshot.js";
import { git, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const list = (path: string): ProjectToolCall => ({ tool: "list", path, pattern: "", startLine: 0, endLine: 0 });
const read = (path: string, startLine = 0, endLine = 0): ProjectToolCall => ({
  tool: "read",
  path,
  pattern: "",
  startLine,
  endLine,
});
const search = (path: string, pattern: string): ProjectToolCall => ({
  tool: "search",
  path,
  pattern,
  startLine: 0,
  endLine: 0,
});

/** A committed project with a few source files and a secret, and its HEAD. */
async function project() {
  const root = await makeRepoWithCommit(await tempDir());
  await mkdir(join(root, "src", "users"), { recursive: true });
  await writeFile(join(root, "src", "users", "service.ts"), "export function createUser() {}\n");
  await writeFile(
    join(root, "src", "app.ts"),
    `${Array.from({ length: 30 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n")}\n`,
  );
  await writeFile(join(root, ".env"), "createUser_SECRET=hunter2\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "code");
  const helper = new GitHelper(root);
  const sha = git(root, "rev-parse", "HEAD");
  return { root, helper, sha, paths: await helper.listFilesAt(sha) };
}

describe("ProjectExplorer tools", () => {
  it("lists folders with their file counts", async () => {
    const { helper, sha, paths } = await project();
    const explorer = new ProjectExplorer(commitSource(helper, sha, paths), { isComplete: false });

    expect(await explorer.run(list(""))).toBe(".env\nREADME.md\nsrc/ (2 files)");
    expect(await explorer.run(list("./src/"))).toBe("app.ts\nusers/ (1 files)");
    expect(await explorer.run(list("nope"))).toBe("No folder nope in the project.");
  });

  it("reads a whole file, or just the lines asked for, with line numbers", async () => {
    const { helper, sha, paths } = await project();
    const explorer = new ProjectExplorer(commitSource(helper, sha, paths), { isComplete: false });

    const whole = await explorer.run(read("src/users/service.ts"));
    expect(whole).toBe("src/users/service.ts, lines 1-1 of 1:\n1| export function createUser() {}");
    const some = await explorer.run(read("src/app.ts", 10, 12));
    expect(some).toBe(
      "src/app.ts, lines 10-12 of 30:\n10| const line10 = 10;\n11| const line11 = 11;\n12| const line12 = 12;",
    );
    expect(await explorer.run(read("src/app.ts", 29))).toContain("lines 29-30 of 30");
    expect(await explorer.run(read("src/app.ts", 40))).toBe("src/app.ts has only 30 lines.");
  });

  it("searches the project, or one folder, for a pattern, ignoring case", async () => {
    const { helper, sha, paths } = await project();
    const explorer = new ProjectExplorer(commitSource(helper, sha, paths), { isComplete: false });

    expect(await explorer.run(search("", "CREATEUSER"))).toBe(
      ".env:1: createUser_SECRET=<hidden>\nsrc/users/service.ts:1: export function createUser() {}",
    );
    expect(await explorer.run(search("src/users", "line1"))).toBe("No matches.");
    expect(await explorer.run(search("lib", "x"))).toBe("No file or folder lib in the project.");
    expect(await explorer.run(search("", "("))).toMatch(/^Failed: /);
  });

  it("never shows private files, anything outside the project, or a value in an env file", async () => {
    const { helper, sha, paths } = await project();
    const explorer = new ProjectExplorer(commitSource(helper, sha, paths), { isComplete: false });

    expect(await explorer.run(read(".env"))).toBe(".env, lines 1-1 of 1:\n1| createUser_SECRET=<hidden>");
    expect(await explorer.run(read("../etc/passwd"))).toMatch(/^No file/);
    expect(await explorer.run(read(".git/config"))).toMatch(/^No file/);
    expect(await explorer.run(search("", "hunter2"))).toBe("No matches.");
    expect(await explorer.run(list(""))).not.toContain(".git");
  });

  it("reads and searches the working tree, untracked files included", async () => {
    const { root, helper } = await project();
    await writeFile(join(root, "notes.md"), "TODO: wire createUser\n");
    const explorer = new ProjectExplorer(workingTreeSource(helper, root, await helper.listFiles()), {
      isComplete: false,
    });

    expect(await explorer.run(search("", "wire"))).toBe("notes.md:1: TODO: wire createUser");
    expect(await explorer.run(read("notes.md"))).toContain("1| TODO: wire createUser");
  });
});

const planPrompt: RolePrompt<{ task: string }, { plan: string }> = {
  role: "planner",
  name: "plan",
  system: "Plan the change.",
  schema: z.strictObject({ plan: z.string() }),
  render: ({ task }) => [{ role: "user", content: `Task: ${task}` }],
};

describe("runRole with an explorer", () => {
  it("lets the role look at files first, then answers with what it found", async () => {
    const { helper, sha } = await project();
    const explorer = await commitExplorer(helper, sha);
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ tools: [search("", "createUser")] }),
      JSON.stringify({ tools: [read("src/users/service.ts")] }),
      JSON.stringify({ tools: [] }),
      JSON.stringify({ plan: "Reuse createUser." }),
    ]);

    const { value } = await runRole(provider, planPrompt, { task: "add users" }, { explorer });

    expect(value).toEqual({ plan: "Reuse createUser." });
    expect(requests).toHaveLength(4);
    // The explore calls and the answer share the system prompt and the request, so the prompt cache covers both.
    expect(requests[0]?.system).toBe(requests[3]?.system);
    expect(requests[0]?.messages[0]?.content).toMatch(/^Task: add users\n\nBefore you answer, you can look/);
    expect(requests[0]?.messages[0]?.content).toContain("only looking at the project");
    expect(requests[0]?.messages[0]?.stablePrefixLength).toBe("Task: add users".length);
    expect(requests[3]?.messages[0]?.stablePrefixLength).toBe("Task: add users".length);
    expect(requests[1]?.messages[0]?.content).toContain("src/users/service.ts:1: export function createUser() {}");
    const final = requests[3]?.messages[0]?.content ?? "";
    expect(final).toMatch(/^Task: add users\n\nWhat you found when you looked at the project:/);
    expect(final).toContain('--- look 1: search "createUser" in the project ---');
    expect(final).toContain("--- look 2: read src/users/service.ts ---\nsrc/users/service.ts, lines 1-1 of 1:");
    expect(final).not.toContain("Before you answer");
    expect(final).not.toContain("only looking at the project");
  });

  it("says in the chat what the role is looking for, from each round's say", async () => {
    const { helper, sha } = await project();
    const explorer = await commitExplorer(helper, sha);
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ tools: [search("", "createUser")], say: "I'll look for an existing createUser first." }),
      JSON.stringify({ tools: [], say: "" }),
      JSON.stringify({ plan: "Reuse createUser." }),
    ]);
    const activity: Activity[] = [];

    await withActivity(
      (a) => activity.push(a),
      () => runRole(provider, planPrompt, { task: "add users" }, { explorer }),
    );

    expect(activity.filter((a) => a.isNote).map((a) => a.message)).toEqual([
      "I'll look for an existing createUser first.",
    ]);
    expect(requests[0]?.messages[0]?.content).toContain("Whenever you ask for tools, also set say");
  });

  it("explores once per role: later calls reuse the findings without asking again", async () => {
    const { helper, sha } = await project();
    const explorer = await commitExplorer(helper, sha);
    const { provider, requests } = scriptedProvider([
      JSON.stringify({ tools: [read("README.md")] }),
      JSON.stringify({ tools: [] }),
      JSON.stringify({ plan: "First." }),
      JSON.stringify({ plan: "Retry." }),
    ]);

    await runRole(provider, planPrompt, { task: "a" }, { explorer });
    const retry = await runRole(provider, planPrompt, { task: "a again" }, { explorer });

    expect(retry.value).toEqual({ plan: "Retry." });
    expect(requests[3]?.messages[0]?.content).toContain("--- look 1: read README.md ---");
  });

  it(`stops after ${MAX_EXPLORE_ROUNDS} rounds of tools`, async () => {
    const { helper, sha } = await project();
    const explorer = await commitExplorer(helper, sha);
    const again = JSON.stringify({ tools: [list("")] });
    const { provider, requests } = scriptedProvider([
      ...Array.from({ length: MAX_EXPLORE_ROUNDS }, () => again),
      JSON.stringify({ plan: "Done." }),
    ]);

    await runRole(provider, planPrompt, { task: "a" }, { explorer });

    expect(requests).toHaveLength(MAX_EXPLORE_ROUNDS + 1);
    expect(requests[MAX_EXPLORE_ROUNDS - 1]?.messages[0]?.content).toContain("This is the last round of tools.");
    expect(explorer.results).toHaveLength(MAX_EXPLORE_ROUNDS);
  });

  it("answers straight away when the request already shows every file", async () => {
    const { helper, sha, paths } = await project();
    const explorer = snapshotExplorer((p) => commitSource(helper, sha, p), { paths, files: [], omitted: [] });
    const { provider, requests } = scriptedProvider([JSON.stringify({ plan: "Small." })]);

    await runRole(provider, planPrompt, { task: "a" }, { explorer });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.content).toMatch(/^Task: a\n\nRespond with a single JSON value/);
  });

  it("answers without findings when the model can't produce a valid tools list", async () => {
    const { helper, sha } = await project();
    const explorer = await commitExplorer(helper, sha);
    const { provider, requests } = scriptedProvider(["nonsense", "more nonsense", '{"plan":"Anyway."}']);

    const { value } = await runRole(provider, planPrompt, { task: "a" }, { explorer });

    expect(value).toEqual({ plan: "Anyway." });
    expect(requests[2]?.messages[0]?.content).toMatch(/^Task: a\n\nRespond with a single JSON value/);
  });
});

describe("snapshotExplorer in a large project", () => {
  it("explores when the snapshot left a file out", async () => {
    const { root, helper } = await project();
    await writeFile(join(root, "big.ts"), `${"// filler\n".repeat(MAX_SNAPSHOT_FILE_BYTES / 10 + 1)}`);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "big");
    const sha = git(root, "rev-parse", "HEAD");
    const paths = await helper.listFilesAt(sha);
    const explorer = snapshotExplorer((p) => commitSource(helper, sha, p), { paths, files: [], omitted: ["big.ts"] });

    expect(explorer.shouldExplore("planner")).toBe(true);
    expect(await explorer.run(read("big.ts", 1, 2))).toBe("big.ts, lines 1-2 of 5001:\n1| // filler\n2| // filler");
  });
});

describe("ProjectExplorer.lookAgain", () => {
  it("lets a role look once more, with a fresh allowance, after its tools ran out", async () => {
    const { helper, sha, paths } = await project();
    const explorer = new ProjectExplorer(commitSource(helper, sha, paths), { isComplete: false });
    const eight = Array.from({ length: 8 }, () => list("src"));
    // Three full rounds spend every tool call the step has.
    await explorer.explore(async () => ({ tools: eight, say: "" }), { role: "chunker", messages: [] });
    expect(explorer.results).toHaveLength(24);
    expect(explorer.shouldExplore("chunker")).toBe(false);

    explorer.lookAgain("chunker", "Follow the error.");
    expect(explorer.shouldExplore("chunker")).toBe(true);
    const notes: string[] = [];
    await explorer.explore(
      async (messages) => {
        notes.push(String(messages.at(-1)?.content));
        return notes.length === 1 ? { tools: [read("src/users/service.ts")], say: "" } : { tools: [], say: "" };
      },
      { role: "chunker", messages: [{ role: "user", content: "Fix it." }] },
    );

    expect(explorer.results.at(-1)?.output).toContain("export function createUser() {}");
    expect(notes[0]).toContain("Follow the error.");
  });
});

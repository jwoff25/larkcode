import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { type Triage, triageMessage } from "./chat.js";
import { describeChatContext } from "./chat-context.js";
import { chatFilesDir } from "./chat-files.js";
import {
  type ChatToolCall,
  type ChatToolsOptions,
  type PermissionAnswer,
  type PermissionQuestion,
  runChatTool,
} from "./chat-tools.js";
import { explainMessage } from "./explain-mode.js";
import { initHarness } from "./init.js";
import { PermissionStore } from "./permissions.js";
import { projectStateDir } from "./state-dir.js";
import { fakeGitHub, makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const README = {
  type: "file",
  name: "README.md",
  path: "README.md",
  sha: "r",
  size: 6,
  encoding: "base64",
  content: Buffer.from("# Lib\n").toString("base64"),
};

/** A fake GitHub with one repository, acme/lib, holding a README. */
function fakeLib() {
  return fakeGitHub({
    "GET /repos/acme/lib": {
      full_name: "acme/lib",
      description: "A library",
      default_branch: "main",
      private: false,
      html_url: "https://github.com/acme/lib",
    },
    "GET /repos/acme/lib/git/trees/main?recursive=1": { tree: [{ path: "README.md", type: "blob" }], truncated: false },
    "GET /repos/acme/lib/contents/README.md": README,
    "GET /repos/acme/lib/branches/docs": { name: "docs" },
    "GET /repos/acme/lib/contents/NOTES.md?ref=docs": [404, { message: "Not Found" }],
    "PUT /repos/acme/lib/contents/NOTES.md": { commit: { html_url: "https://github.com/acme/lib/commit/9" } },
  });
}

async function setup(env: Record<string, string> = { GITHUB_TOKEN: "ghp_test" }) {
  const [root, config] = await Promise.all([tempDir(), tempDir()]);
  await makeRepoWithCommit(root);
  await initHarness(root);
  const store = new PermissionStore(join(config, "permissions.json"));
  const github = fakeLib();
  const questions: PermissionQuestion[] = [];
  const answers: PermissionAnswer[] = [];
  const options: ChatToolsOptions = {
    permissions: store,
    home: "/nonexistent-home",
    env: { PATH: process.env.PATH, ...env },
    fetch: github.fetch,
    ask: async (question) => {
      questions.push(question);
      return answers.shift() ?? { kind: "deny" };
    },
  };
  return { root, store, github, options, questions, answers };
}

const github = (repository: string, ...command: string[]): ChatToolCall => ({
  tool: "github",
  path: repository,
  command,
});

describe("GitHub chat tools", () => {
  it("reads an attached repository without asking", async () => {
    const { root, store, options, questions } = await setup();
    await store.add({ kind: "project", projectRoot: root }, { repositories: ["acme/lib"] });

    const result = await runChatTool(root, github("acme/lib", "read", "README.md"), options);

    expect(result).toMatchObject({ status: "done", output: "# Lib\n" });
    expect(questions).toEqual([]);
  });

  it("asks before reading a repository that isn't attached, and remembers it when always allowed", async () => {
    const { root, store, options, questions, answers } = await setup();
    answers.push({ kind: "always", choice: 0 });

    const first = await runChatTool(root, github("acme/lib", "read", "README.md"), options);
    const second = await runChatTool(root, github("acme/lib", "read", "README.md"), options);

    expect([first.status, second.status]).toEqual(["done", "done"]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.always[0]?.rules).toEqual(["GitHub(acme/lib)"]);
    expect((await store.forProject(root)).allow).toEqual(["GitHub(acme/lib)"]);
  });

  it("refuses to write while writing to GitHub is off, without asking", async () => {
    const { root, store, options, questions, github: fake } = await setup();
    await store.add({ kind: "project", projectRoot: root }, { repositories: ["acme/lib"] });

    const result = await runChatTool(root, github("acme/lib", "write", "NOTES.md", "docs", "Add notes", "hi"), options);

    expect(result.status).toBe("denied");
    expect(result.output).toMatch(/writing to GitHub is off/);
    expect(questions).toEqual([]);
    expect(fake.seen).toEqual([]);
  });

  it("writes after the user approves when writes ask", async () => {
    const { root, store, options, questions, answers, github: fake } = await setup();
    await store.setGitHubWrite({ kind: "global" }, "ask");
    answers.push({ kind: "once" });

    const result = await runChatTool(root, github("acme/lib", "write", "NOTES.md", "docs", "Add notes", "hi"), options);

    expect(result).toMatchObject({ status: "done" });
    expect(result.output).toContain("Created NOTES.md on docs: https://github.com/acme/lib/commit/9");
    expect(questions[0]?.request).toMatchObject({ tool: "github", repository: "acme/lib", access: "write" });
    expect(fake.seen.find((r) => r.method === "PUT")?.auth).toBe("Bearer ghp_test");
  });

  it("needs a token to write, and refuses writes in explain mode", async () => {
    const noToken = await setup({});
    await noToken.store.setGitHubWrite({ kind: "global" }, "allow");
    const call = github("acme/lib", "write", "NOTES.md", "docs", "m", "x");
    expect((await runChatTool(noToken.root, call, noToken.options)).output).toMatch(/No GitHub token is connected/);

    const lookOnly = await setup();
    await lookOnly.store.setGitHubWrite({ kind: "global" }, "allow");
    const result = await runChatTool(lookOnly.root, call, { ...lookOnly.options, isLookOnly: true });
    expect(result).toMatchObject({ status: "denied", output: expect.stringMatching(/explain mode/) });
  });

  it("reports a bad call as a failure for the model to fix", async () => {
    const { root, options } = await setup();
    const result = await runChatTool(root, github("not a repo", "read"), options);
    expect(result).toMatchObject({ status: "failed", output: expect.stringMatching(/isn't a GitHub repository/) });
  });
});

describe("chat context", () => {
  it("describes attached folders and repositories, and says when one can't be read", async () => {
    const { root, store, options } = await setup();
    const folder = await tempDir();
    await mkdir(join(folder, "docs"));
    await writeFile(join(folder, "notes.md"), "x");
    await store.add(
      { kind: "project", projectRoot: root },
      { directories: [folder], repositories: ["acme/lib", "acme/gone"] },
    );

    const text = (await describeChatContext(root, options)) ?? "";

    expect(text).toContain("The user attached these to the chat for context");
    expect(text).toContain(`Folder ${folder}:\ndocs/\nnotes.md`);
    expect(text).toContain("GitHub repository acme/lib (public), branch main");
    expect(text).toContain("README.md:\n# Lib");
    expect(text).toMatch(/GitHub repository acme\/gone: couldn't be read \(Not found on GitHub/);
  });

  it("names only the chat files folder when nothing is attached", async () => {
    const { root, options } = await setup();
    expect(await describeChatContext(root, options)).toBe(
      `LarkCode's folder for this project: ${projectStateDir(root)}\nFiles the user has sent, in ${chatFilesDir(root)}: none yet`,
    );
  });

  it("goes into the chat's and the explainer's prompts", async () => {
    const { root, store, options } = await setup();
    await store.add({ kind: "project", projectRoot: root }, { repositories: ["acme/lib"] });
    const triage: Triage = {
      assessment: "A question.",
      route: "answer",
      session: null,
      estimatedLines: 0,
      change: null,
      bigRequest: null,
      reply: "It's a library.",
      tools: [],
      say: "",
    };
    const planner = scriptedProvider([JSON.stringify(triage)]);
    const explainer = scriptedProvider([JSON.stringify({ reply: "A library.", notes: [] })]);

    await triageMessage(root, "What is acme/lib?", "code", {
      providerFor: (_role: Role) => planner.provider,
      tools: options,
    });
    await explainMessage(root, "What is acme/lib?", {
      providerFor: (_role: Role) => explainer.provider,
      tools: options,
    });

    expect(planner.requests[0]?.messages[0]?.content).toContain("GitHub repository acme/lib");
    expect(planner.requests[0]?.system).toContain("Writing to GitHub, only when the user asks for it");
    expect(explainer.requests[0]?.messages[0]?.content).toContain("GitHub repository acme/lib");
    expect(explainer.requests[0]?.system).not.toContain("Writing to GitHub");
  });
});

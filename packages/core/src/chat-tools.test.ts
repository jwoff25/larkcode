import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProviderRequestError } from "@larkcode/providers";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { type Activity, withActivity } from "./activity.js";
import { saveChatAttachments } from "./attachments.js";
import { type Triage, triageMessage } from "./chat.js";
import { chatFilesDir } from "./chat-files.js";
import {
  answerWithTools,
  BEFORE_CHAT_COMMAND_CHECKPOINT_LABEL,
  CHAT_COMMAND_LIMITS,
  CHAT_LOOK_LIMITS,
  type ChatToolCall,
  type ChatToolsOptions,
  chatCheckpointer,
  MAX_TOOL_ROUNDS,
  type PermissionAnswer,
  type PermissionQuestion,
  runChatTool,
  toolImages,
} from "./chat-tools.js";
import { LarkCodeError } from "./errors.js";
import { explainMessage } from "./explain-mode.js";
import { GitHelper } from "./git.js";
import { initHarness } from "./init.js";
import { PermissionStore } from "./permissions.js";
import { projectStateDir } from "./state-dir.js";
import { makeRepoWithCommit, PNG_BASE64, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

/** A project, a folder outside it with a notes file, and a permissions file of their own. */
async function setup() {
  const [root, other, config] = await Promise.all([tempDir(), tempDir(), tempDir()]);
  await makeRepoWithCommit(root);
  await initHarness(root);
  await writeFile(join(other, "notes.txt"), "Remember the milk.\n");
  await mkdir(join(other, "sub"));
  return { root, other, store: new PermissionStore(join(config, "permissions.json")) };
}

/** Tool options that answer every question with `answers` in turn, and record the questions and steps. */
function toolOptions(store: PermissionStore, answers: PermissionAnswer[] = []) {
  const questions: PermissionQuestion[] = [];
  const steps: string[] = [];
  const options: ChatToolsOptions = {
    permissions: store,
    home: "/nonexistent-home",
    env: { PATH: process.env.PATH, OPENAI_API_KEY: "sk-secret" },
    ask: async (question) => {
      questions.push(question);
      return answers.shift() ?? { kind: "deny" };
    },
    onStep: (text) => steps.push(text),
  };
  return { options, questions, steps };
}

const read = (path: string): ChatToolCall => ({ tool: "read", path, command: [] });
const run = (path: string, ...command: string[]): ChatToolCall => ({ tool: "run", path, command });
/** Runs Node itself, so the command works on every OS. */
const node = (path: string, script: string): ChatToolCall => run(path, process.execPath, "-e", script);

describe("runChatTool", () => {
  it("reads a file and lists a folder inside the project without asking", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "hello\n");
    const { options, questions } = toolOptions(store);

    const file = await runChatTool(root, read("a.txt"), options);
    const folder = await runChatTool(root, read("."), options);

    expect(file).toMatchObject({ status: "done", output: "hello\n" });
    await writeFile(join(root, ".env"), "API_KEY=sk-1\n");
    expect(await runChatTool(root, read(".env"), options)).toMatchObject({ output: "API_KEY=<hidden>\n" });
    expect(folder.status).toBe("done");
    expect(folder.output.split("\n")).toEqual(expect.arrayContaining([".git/", "a.txt"]));
    expect(questions).toEqual([]);
  });

  it("asks before reading outside the project, and reads once allowed", async () => {
    const { root, other, store } = await setup();
    const { options, questions, steps } = toolOptions(store, [{ kind: "once" }]);

    const result = await runChatTool(root, read(other), options);

    expect(result).toMatchObject({ status: "done", output: "notes.txt\nsub/" });
    expect(questions).toHaveLength(1);
    expect(questions[0]?.reason).toBe("Outside the project and the extra folders");
    expect(steps.at(-1)).toMatch(/^Read `/);
    // "once" saves nothing, so the next read asks again.
    expect(await store.forProject(root)).toMatchObject({ allow: [], additionalDirectories: [] });
  });

  it("saves the read-only setting when the user picks it, and asks no more for commands that only read", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one\ntwo\n");
    const { options, questions } = toolOptions(store, [{ kind: "always", choice: 1 }]);

    await runChatTool(root, run(".", "sed", "-n", "1p", "a.txt"), options);
    await runChatTool(root, run(".", "sed", "-n", "2p", "a.txt"), options);

    expect(questions).toHaveLength(1);
    expect(await store.forProject(root)).toMatchObject({ allow: [], commandApproval: "read-only" });
  });

  it("runs a deleting command unasked when every command is allowed, after a checkpoint", async () => {
    const { root, store } = await setup();
    await store.setCommandApproval({ kind: "project", projectRoot: root }, "all");
    const { options, questions } = toolOptions(store);
    let checkpoints = 0;
    const checkpoint = async () => {
      checkpoints += 1;
      return "refs/x";
    };

    await runChatTool(root, node(".", "fs.rmSync('README.md', { force: true })"), { ...options, checkpoint });

    expect(questions).toEqual([]);
    expect(checkpoints).toBe(1);
  });

  it("reads the user's skill folders without asking, since the chat is shown the skills by path", async () => {
    const { root, other, store } = await setup();
    await mkdir(join(other, ".claude", "skills", "deploy"), { recursive: true });
    await writeFile(join(other, ".claude", "skills", "deploy", "SKILL.md"), "Deploy with care.\n");
    const { options, questions } = toolOptions(store);

    const result = await runChatTool(root, read("~/.claude/skills/deploy/SKILL.md"), { ...options, home: other });
    const elsewhere = await runChatTool(root, read("~/notes.txt"), { ...options, home: other });

    expect(result).toMatchObject({ status: "done", output: "Deploy with care.\n" });
    expect(elsewhere.status).toBe("denied");
    expect(questions).toHaveLength(1);
  });

  it("remembers the folder when the user always allows it, and asks no more", async () => {
    const { root, other, store } = await setup();
    const { options, questions } = toolOptions(store, [{ kind: "always", choice: 0 }]);

    await runChatTool(root, read(other), options);
    const second = await runChatTool(root, read(join(other, "notes.txt")), options);

    expect(second).toMatchObject({ status: "done", output: "Remember the milk.\n" });
    expect(questions).toHaveLength(1);
    expect((await store.forProject(root)).additionalDirectories).toHaveLength(1);
  });

  it("tells the model when the user says no, with what they said", async () => {
    const { root, other, store } = await setup();
    const { options } = toolOptions(store, [{ kind: "deny", note: "Not that folder." }]);

    const result = await runChatTool(root, read(other), options);

    expect(result).toEqual({
      call: read(other),
      status: "denied",
      output: "The user didn't allow this. They said: Not that folder.",
    });
  });

  it("refuses what needs asking when the user can't be asked", async () => {
    const { root, other, store } = await setup();
    const { options } = toolOptions(store);

    const result = await runChatTool(root, read(other), { ...options, ask: undefined });

    expect(result.status).toBe("denied");
    expect(result.output).toContain("can't be asked here");
  });

  it("refuses what a deny rule covers without asking", async () => {
    const { root, other, store } = await setup();
    await store.add({ kind: "global" }, { list: "deny", rules: [`Read(${other})`] });
    const { options, questions } = toolOptions(store, [{ kind: "once" }]);

    const result = await runChatTool(root, read(join(other, "notes.txt")), options);

    expect(result).toMatchObject({ status: "denied", output: `Not allowed: Denied by the rule Read(${other}).` });
    expect(questions).toEqual([]);
  });

  it("runs an allowed command in another folder with no credentials in its environment", async () => {
    const { root, other, store } = await setup();
    const { options } = toolOptions(store, [{ kind: "once" }]);
    const script = "console.log(require('fs').readdirSync('.').join(','), process.env.OPENAI_API_KEY ?? 'no key')";

    const result = await runChatTool(root, node(other, script), options);

    expect(result.status).toBe("done");
    expect(result.output).toContain("notes.txt,sub no key");
    expect(result.output).toContain("Exit code 0.");
  });

  it("saves a rule for the command when the user always allows it", async () => {
    const { root, store } = await setup();
    const { options, questions } = toolOptions(store, [{ kind: "always", choice: 0 }]);

    await runChatTool(root, node(root, "process.exit(3)"), options);
    const second = await runChatTool(root, node(root, "process.exit(3)"), options);

    expect(second.output).toContain("Exit code 3.");
    expect(questions).toHaveLength(1);
    expect((await store.forProject(root)).allow).toEqual([`Bash(${process.execPath} -e process.exit(3))`]);
  });

  it("reports a missing file, a missing folder, an empty command and a program that won't start", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "global" }, { rules: ["Bash"] });
    const { options } = toolOptions(store);

    const results = await Promise.all([
      runChatTool(root, read("missing.txt"), options),
      runChatTool(root, run("missing-folder", "ls"), options),
      runChatTool(root, run("."), options),
      runChatTool(root, run(".", "no-such-program-larkcode"), options),
    ]);

    expect(results.map((r) => r.status)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(results[0]?.output).toContain("doesn't exist");
    expect(results[1]?.output).toContain("isn't a folder");
    expect(results[2]?.output).toContain("command is empty");
    expect(results[3]?.output).toContain('Could not run "no-such-program-larkcode"');
  });

  it("checkpoints the project once before the first command that may change it, and tells the model", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "global" }, { rules: ["Bash"] });
    await writeFile(join(root, "keep.txt"), "before\n");
    const { options } = toolOptions(store);
    const saves: string[] = [];
    const checkpoint = chatCheckpointer(root);
    options.checkpoint = async () => {
      const ref = await checkpoint();
      saves.push(ref ?? "none");
      return ref;
    };

    const looked = await runChatTool(root, run(".", "ls"), options);
    const first = await runChatTool(root, node(root, "require('fs').rmSync('keep.txt')"), options);
    const second = await runChatTool(root, node(root, "process.exit(0)"), options);

    expect(looked.output).not.toContain("checkpoint");
    expect(saves).toHaveLength(2);
    expect(new Set(saves).size).toBe(1);
    const ref = `refs/larkcode/checkpoints/${BEFORE_CHAT_COMMAND_CHECKPOINT_LABEL}`;
    expect(saves[0]).toBe(ref);
    expect(first.output).toContain(`saved in the checkpoint ${ref}`);
    expect(second.output).toContain(ref);
    const git = new GitHelper(root);
    expect(await git.resolveRef(ref)).toBeDefined();
    expect(execFileSync("git", ["show", `${ref}:keep.txt`], { cwd: root, encoding: "utf8" })).toBe("before\n");
  });

  it.skipIf(process.platform === "win32")(
    "checkpoints a project opened through a link, and offers no folder of it to always allow",
    async () => {
      const { root, other, store } = await setup();
      const link = join(other, "project");
      await symlink(root, link);
      const { options, questions } = toolOptions(store, [{ kind: "once" }]);
      options.checkpoint = chatCheckpointer(link);

      const result = await runChatTool(link, node(".", "process.exit(0)"), options);

      expect(result.output).toContain("saved in the checkpoint");
      expect(questions[0]?.always.flatMap((choice) => choice.directories)).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "deletes files when the user allows it, asking every time and never touching LarkCode's state",
    async () => {
      const { root, store } = await setup();
      await mkdir(join(root, "client"));
      await writeFile(join(root, "client", "app.js"), "x\n");
      const { options, questions } = toolOptions(store, [{ kind: "once" }, { kind: "once" }]);

      const wiped = await runChatTool(root, run(".", "rm", "-rf", "client"), options);
      const harness = await runChatTool(root, run(".", "rm", "-rf", projectStateDir(root)), options);

      expect(wiped.status).toBe("done");
      await expect(readFile(join(root, "client", "app.js"))).rejects.toThrow();
      expect(questions).toHaveLength(1);
      expect(questions[0]?.always).toEqual([]);
      expect(harness).toMatchObject({ status: "denied" });
      expect(harness.output).toContain("LarkCode's own state");
      await expect(readFile(join(projectStateDir(root), "cursor.json"), "utf8")).resolves.toContain("phase");
    },
  );

  it.skipIf(process.platform === "win32")(
    "copies a picture an older version kept into the project without asking",
    async () => {
      const { root, store } = await setup();
      const older = join(projectStateDir(root), "attachments");
      await mkdir(older);
      await writeFile(join(older, "3892f0f3.png"), Buffer.from(PNG_BASE64, "base64"));
      const { options, questions } = toolOptions(store);

      await runChatTool(root, run(".", "mkdir", "-p", "public/images"), options);
      const copied = await runChatTool(
        root,
        run(".", "cp", join(older, "3892f0f3.png"), "public/images/screen.png"),
        options,
      );

      expect(copied.status).toBe("done");
      expect((await readFile(join(root, "public", "images", "screen.png"))).toString("base64")).toBe(PNG_BASE64);
      expect(questions).toEqual([]);
    },
  );

  it("shows the model an image it reads, such as one the user sent earlier", async () => {
    const { root, store } = await setup();
    await saveChatAttachments(root, [{ name: "logo.png", data: PNG_BASE64 }]);
    const planner = scriptedProvider([
      JSON.stringify(triage({ tools: [read(join(chatFilesDir(root), "logo.png"))] })),
      JSON.stringify(triage({ reply: "It's a lark." })),
    ]);

    const result = await triageMessage(root, "What does the logo I sent look like?", "code", {
      providerFor: () => planner.provider,
      tools: toolOptions(store).options,
    });

    expect(result.triage.reply).toBe("It's a lark.");
    expect(planner.requests[0]?.messages[0]?.images ?? []).toEqual([]);
    expect(planner.requests[1]?.messages[0]?.images).toEqual([{ mediaType: "image/png", data: PNG_BASE64 }]);
    expect(planner.requests[1]?.messages[0]?.content).toContain("(an image, 70 bytes, attached to this message)");
  });

  it("goes on without the image when the model can't read images", async () => {
    const { root, store } = await setup();
    await saveChatAttachments(root, [{ name: "logo.png", data: PNG_BASE64 }]);
    const { options } = toolOptions(store);
    const seen: (string | undefined)[] = [];

    const result = await answerWithTools(root, options, async (results) => {
      if (results.length === 0) return { tools: [read(join(chatFilesDir(root), "logo.png"))], text: "" };
      seen.push(results[0]?.output);
      if (toolImages(results).length > 0) {
        throw new LarkCodeError("The planner model failed.", {
          cause: new ProviderRequestError("deepseek", "image input is not supported"),
        });
      }
      return { tools: [], text: "I can't see it." };
    });

    expect(result.text).toBe("I can't see it.");
    expect(seen[1]).toContain("couldn't be shown to you");
  });

  it("says a binary file is binary rather than showing it", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "image.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const { options } = toolOptions(store);

    expect(await runChatTool(root, read("image.bin"), options)).toMatchObject({ output: "(binary file, 4 bytes)" });
  });

  it.skipIf(process.platform === "win32")("asks before following a symlink out of the project", async () => {
    const { root, other, store } = await setup();
    await symlink(other, join(root, "elsewhere"));
    const { options, questions } = toolOptions(store);

    const result = await runChatTool(root, read("elsewhere/notes.txt"), options);

    expect(result.status).toBe("denied");
    expect(questions).toHaveLength(1);
  });

  it("stops a command that runs too long or goes quiet, and says which", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "global" }, { rules: ["Bash"] });
    const { options } = toolOptions(store);
    const talkative = node(root, "setInterval(() => console.log('tick'), 50)");
    const quiet = node(root, "console.log('ready'); setInterval(() => {}, 1000)");

    const long = await runChatTool(root, talkative, { ...options, commandLimits: { total: 3000, silence: 2500 } });
    const stuck = await runChatTool(root, quiet, { ...options, commandLimits: { total: 60_000, silence: 1500 } });

    expect(long.output).toContain("tick");
    expect(long.output).toContain("Stopped: it was still running after 3s.");
    expect(stuck.output).toContain("ready");
    expect(stuck.output).toContain("Stopped: it printed nothing for 2s");
  });

  it("gives an install or a build minutes, and a look 30 seconds", () => {
    expect(CHAT_COMMAND_LIMITS.total).toBeGreaterThanOrEqual(10 * 60_000);
    expect(CHAT_LOOK_LIMITS.total).toBe(30_000);
  });

  it("shows how a slow command is getting on, with env values hidden", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "global" }, { rules: ["Bash"] });
    await writeFile(join(root, ".env"), "API_KEY=sk-12345678\n");
    const { options } = toolOptions(store);
    const activity: Activity[] = [];
    const script = "console.log('using sk-12345678'); setTimeout(() => {}, 4500)";

    await withActivity(
      (a) => activity.push(a),
      () => runChatTool(root, node(root, script), options),
    );

    expect(activity[0]?.message).toMatch(/^Running `.*` for \ds: using <hidden>$/);
    expect(activity.at(-1)).toMatchObject({ done: true, message: expect.stringMatching(/ran for \ds$/) });
    expect(new Set(activity.map((a) => a.key)).size).toBe(1);
  });

  it("stops the command when the user stops the chat", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "global" }, { rules: ["Bash"] });
    const { options } = toolOptions(store);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 500);

    await expect(
      runChatTool(root, node(root, "setInterval(() => {}, 1000)"), { ...options, signal: controller.signal }),
    ).rejects.toThrow(/aborted/);
  });

  it("hides the user's env values in what any command prints", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, ".env"), "API_KEY=sk-12345678\nPORT=3000\n");
    const { options } = toolOptions(store, [{ kind: "once" }]);
    const script = "console.log(require('fs').readFileSync('.env','utf8'))";

    const result = await runChatTool(root, node(root, script), options);

    expect(result.output).toContain("API_KEY=<hidden>\nPORT=<hidden>");
    expect(result.output).not.toContain("sk-1234");
  });

  it.skipIf(process.platform === "win32")("searches the project without asking, leaving env files out", async () => {
    const { root, store } = await setup();
    await mkdir(join(root, "server"));
    await writeFile(join(root, "server", ".env.local"), "API_KEY=sk-12345678\n");
    await writeFile(join(root, ".env.example"), "API_KEY=\n");
    await writeFile(join(root, "server", "a.js"), "process.env.API_KEY\n");
    const { options, questions } = toolOptions(store);

    const all = await runChatTool(root, run(".", "grep", "-ro", "API_KEY.*", "."), options);
    const included = await runChatTool(root, run(".", "grep", "-r", "--include=.env*", "--", "KEY", "server"), options);

    expect(questions).toEqual([]);
    expect(all.output).toContain("server/a.js:API_KEY");
    expect(all.output).toContain(".env.example:API_KEY=");
    expect(all.output).not.toContain("sk-1");
    expect(all.output).toContain("Env files (.env.local) were left out");
    expect(included.output).toContain("(no output)");
  });

  it.skipIf(process.platform === "win32")("asks before a recursive command follows a link out", async () => {
    const { root, other, store } = await setup();
    await mkdir(join(root, "docs"));
    await symlink(other, join(root, "docs", "elsewhere"));
    const { options, questions } = toolOptions(store);

    const followed = await runChatTool(root, run(".", "grep", "-R", "milk", "."), options);
    const stayed = await runChatTool(root, run(".", "grep", "-r", "milk", "."), options);

    expect(followed.status).toBe("denied");
    expect(questions).toHaveLength(1);
    expect(questions[0]?.always).toEqual([]);
    expect(stayed).toMatchObject({ status: "done", output: expect.stringContaining("(no output)") });
  });

  it.skipIf(process.platform === "win32")("asks before a command reads a linked file outside the project", async () => {
    const { root, other, store } = await setup();
    await symlink(join(other, "notes.txt"), join(root, "notes.txt"));
    const { options, questions } = toolOptions(store, [{ kind: "always", choice: 0 }]);

    const first = await runChatTool(root, run(".", "cat", "notes.txt"), options);
    const second = await runChatTool(root, run(".", "cat", "notes.txt"), options);

    expect(first.output).toContain("Remember the milk.");
    expect(second.output).toContain("Remember the milk.");
    expect(questions).toHaveLength(1);
  });
});

describe("answerWithTools", () => {
  it("asks again with the results until the model answers without tools", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "hello\n");
    const { options } = toolOptions(store);
    const seen: Array<{ outputs: string[]; roundsLeft: number }> = [];
    const answers = [{ tools: [read("a.txt")] }, { tools: [] as ChatToolCall[] }];

    const answer = await answerWithTools(root, options, async (results, roundsLeft) => {
      seen.push({ outputs: results.map((r) => r.output), roundsLeft });
      return answers.shift() ?? { tools: [] };
    });

    expect(answer).toEqual({ tools: [] });
    expect(seen).toEqual([
      { outputs: [], roundsLeft: MAX_TOOL_ROUNDS },
      { outputs: ["hello\n"], roundsLeft: MAX_TOOL_ROUNDS - 1 },
    ]);
  });

  it("says in the chat what the model is checking and why, for each round that asks for tools", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "hello\n");
    const { options } = toolOptions(store);
    const answers = [
      { tools: [read("a.txt")], say: "First I'll read a.txt to see what it greets." },
      { tools: [] as ChatToolCall[], say: "" },
    ];
    const activity: Activity[] = [];

    await withActivity(
      (a) => activity.push(a),
      () => answerWithTools(root, options, async () => answers.shift() ?? { tools: [], say: "" }),
    );

    expect(activity.filter((a) => a.isNote).map((a) => a.message)).toEqual([
      "First I'll read a.txt to see what it greets.",
    ]);
  });

  it("stops after the last round even if the model still wants tools", async () => {
    const { root, store } = await setup();
    const { options } = toolOptions(store);
    let calls = 0;

    const answer = await answerWithTools(root, options, async () => {
      calls += 1;
      return { tools: [read(".")] };
    });

    expect(answer.tools).toHaveLength(1);
    expect(calls).toBe(MAX_TOOL_ROUNDS + 1);
  });

  it("refuses every tool when tools aren't available", async () => {
    const { root } = await setup();
    const outputs: string[] = [];
    const answers = [{ tools: [read(".")] }, { tools: [] as ChatToolCall[] }];

    await answerWithTools(root, undefined, async (results) => {
      outputs.push(...results.map((r) => `${r.status}: ${r.output}`));
      return answers.shift() ?? { tools: [] };
    });

    expect(outputs).toEqual(["denied: Tools aren't available here."]);
  });
});

const triage = (overrides: Partial<Triage> = {}): Triage => ({
  assessment: "A question about another folder.",
  say: "",
  route: "answer",
  estimatedLines: 0,
  change: null,
  bigRequest: null,
  reply: "It holds notes.txt.",
  session: null,
  tools: [],
  ...overrides,
});

describe("chat models with tools", () => {
  it("lets the planner look in another folder before it answers, and explains the tools in its prompt", async () => {
    const { root, other, store } = await setup();
    const planner = scriptedProvider(
      [triage({ reply: "(looking)", tools: [read(join(other, "notes.txt"))] }), triage()].map((r) => JSON.stringify(r)),
    );
    const { options, questions } = toolOptions(store, [{ kind: "once" }]);

    const result = await triageMessage(root, `What is in ${other}?`, "code", {
      providerFor: (_role: Role) => planner.provider,
      tools: options,
    });

    expect(result).toMatchObject({ route: "answer", triage: { reply: "It holds notes.txt." } });
    expect(questions).toHaveLength(1);
    expect(planner.requests[0]?.system).toContain("Tools: set tools to what you want to look at or run");
    const second = planner.requests[1]?.messages[0]?.content ?? "";
    expect(second).toContain("Results of the tools you asked for:");
    expect(second).toContain("Remember the milk.");
  });

  it("shows the planner what runs from the project and has it find a bug's cause first", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "server.mjs"), "export {};\n");
    await writeFile(join(root, ".env"), "API_TOKEN=abc12345secret\n");
    const planner = scriptedProvider(
      [triage({ reply: "(looking)", tools: [{ tool: "app", path: ".", command: [] }] }), triage()].map((r) =>
        JSON.stringify(r),
      ),
    );
    const { options, questions, steps } = toolOptions(store);
    const shell = { pid: 500, parentPid: 1, startedAt: 0, command: "-zsh", cwd: root };
    const server = {
      pid: 501,
      parentPid: 500,
      startedAt: Date.now() - 3_600_000,
      command: "node server.mjs",
      cwd: root,
    };

    await triageMessage(root, "the image download still fails", "code", {
      providerFor: () => planner.provider,
      tools: {
        ...options,
        listProcesses: async () => [shell, server],
        terminals: () => [{ name: "Terminal 1", pid: 500, output: "TypeError: no font\r\ntoken abc12345secret\r\n" }],
      },
    });

    const [first, second] = planner.requests.map((request) => request.messages[0]?.content ?? "");
    expect(planner.requests[0]?.system).toContain("find the cause before you have any code changed");
    expect(first).toContain("- `node server.mjs` (process 501, in Terminal 1), started 60 minutes ago.");
    expect(first).toMatch(/Changed since it started: .*server\.mjs \(less than a minute ago\)/);
    expect(first).not.toContain("TypeError: no font");
    expect(second).toContain("Terminal 1 printed:\nTypeError: no font\ntoken ");
    expect(second).not.toContain("abc12345secret");
    expect(questions).toEqual([]);
    expect(steps).toEqual(["Look at your running app and the Terminal panel"]);
  });

  it("keeps the running app from a chat that may not read the project", async () => {
    const { root, store } = await setup();
    await store.add({ kind: "project", projectRoot: root }, { list: "deny", rules: ["Read"], directories: [] });
    const { options } = toolOptions(store);

    const result = await runChatTool(root, { tool: "app", path: ".", command: [] }, options);

    expect(result.status).toBe("denied");
  });

  it("lets the explainer use tools too", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "hello\n");
    const explainer = scriptedProvider(
      [
        { reply: "(looking)", notes: [], tools: [read("a.txt")] },
        { reply: "It says hello.", notes: [] },
      ].map((r) => JSON.stringify(r)),
    );

    const { answer } = await explainMessage(root, "What does a.txt say?", {
      providerFor: (_role: Role) => explainer.provider,
      tools: toolOptions(store).options,
    });

    expect(answer.reply).toBe("It says hello.");
    expect(explainer.requests[1]?.messages[0]?.content).toContain("hello\n");
    expect(await readFile(join(root, "a.txt"), "utf8")).toBe("hello\n");
  });
  it("tells the chat to do what the user asks of their machine, and explain mode only to look", async () => {
    const { root, store } = await setup();
    const planner = scriptedProvider([JSON.stringify(triage())]);
    const explainer = scriptedProvider([JSON.stringify({ reply: "Hi.", notes: [] })]);

    await triageMessage(root, "wipe the repo", "code", {
      providerFor: (_role: Role) => planner.provider,
      tools: toolOptions(store).options,
    });
    await explainMessage(root, "wipe the repo", {
      providerFor: (_role: Role) => explainer.provider,
      tools: toolOptions(store).options,
    });

    const chatSystem = planner.requests[0]?.system ?? "";
    expect(chatSystem).toContain("never refuse such a request");
    expect(chatSystem).toContain("wipe the project to start over");
    expect(chatSystem).not.toContain("Only use tools to look");
    expect(explainer.requests[0]?.system).toContain("Only use tools to look, never to change files");
  });
});

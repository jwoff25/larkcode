import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PermissionStore } from "@larkcode/core";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { NotificationParams } from "@larkcode/rpc";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSessionService,
  PERMISSION_ANSWERS,
  permissionAnswer,
  permissionQuestion,
  type SessionService,
} from "./session-service.js";

const dirs: string[] = [];
const services: SessionService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "larkcode-permissions-")));
  dirs.push(dir);
  return dir;
}

const triage = (reply: string, tools: unknown[] = []) => ({
  assessment: "A question about another folder.",
  route: "answer",
  estimatedLines: 0,
  reply,
  session: null,
  tools,
});

/** A git project with LarkCode set up, and a service whose planner replies with `replies`. */
async function setup(replies: unknown[], answer: (question: NotificationParams<"session.question">) => string) {
  const [root, config] = await Promise.all([tempDir(), tempDir()]);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  const permissionsFile = join(config, "permissions.json");
  const { provider } = scriptedProvider(replies.map((reply) => JSON.stringify(reply)));
  const questions: NotificationParams<"session.question">[] = [];
  let service: SessionService | undefined;
  service = createSessionService({
    projectRoot: root,
    env: async () => process.env,
    providerFor: () => provider,
    trustFile: join(config, "trusted-endpoints.json"),
    permissionsFile,
    home: config,
    notify: (name, params) => {
      if (name !== "session.question") return;
      const question = params as NotificationParams<"session.question">;
      questions.push(question);
      void service?.handlers["session.answerQuestion"]({ questionId: question.questionId, answer: answer(question) });
    },
  });
  services.push(service);
  await service.handlers["session.init"]({ mode: "pro" });
  return { root, handlers: service.handlers, questions, store: new PermissionStore(permissionsFile) };
}

describe("chat tools in the desktop app", () => {
  it("asks before the chat reads another folder, and records the read as a step", async () => {
    const other = await tempDir();
    const { handlers, questions } = await setup(
      [
        triage("(looking)", [{ tool: "read", path: join(other, "notes.txt"), command: [] }]),
        triage("It says to remember the milk."),
      ],
      () => "1",
    );
    await writeFile(join(other, "notes.txt"), "Remember the milk.\n");

    const result = await handlers["session.chat"]({ message: `What's in ${other}?`, mode: "code" });

    expect(questions).toHaveLength(1);
    expect(questions[0]?.question).toMatch(/^LarkCode wants to read `.*notes\.txt`\. Outside the project/);
    expect(questions[0]?.suggestions[0]).toBe(PERMISSION_ANSWERS.once.message);
    const turn = result.view.harness?.chat.at(-1);
    expect(turn).toMatchObject({ route: "answer", reply: ["It says to remember the milk."] });
    expect(turn?.steps).toContainEqual({ kind: "answer", text: PERMISSION_ANSWERS.once.message });
    expect(turn?.steps.some((step) => step.text.startsWith("Read `"))).toBe(true);
  });

  it("saves the folder for the project when the user always allows it", async () => {
    const other = await tempDir();
    const { root, handlers, store } = await setup(
      [triage("(looking)", [{ tool: "read", path: other, command: [] }]), triage("Done.")],
      (question) => question.suggestions[1] ?? "",
    );

    await handlers["session.chat"]({ message: "Look there", mode: "code" });

    expect((await store.forProject(root)).additionalDirectories).toEqual([resolve(other)]);
  });

  it("passes the user's own words back to the model when they say no", async () => {
    const other = await tempDir();
    const replies = [triage("(looking)", [{ tool: "read", path: other, command: [] }]), triage("Fine.")];
    const { handlers } = await setup(replies, () => "Don't look in there");

    const result = await handlers["session.chat"]({ message: "Look there", mode: "code" });

    expect(result.view.harness?.chat.at(-1)?.steps).toContainEqual({ kind: "answer", text: "Don't look in there" });
  });
});

describe("permissionQuestion", () => {
  const context = { projectRoot: resolve("/work/app"), home: resolve("/home/jw") };

  it("offers once, always (saying what it saves) and no", () => {
    const question = permissionQuestion(
      {
        request: { tool: "run", cwd: resolve("/home/jw/site"), command: ["git", "log"] },
        reason: "Not a read-only command",
        always: [
          { rules: ["Bash(git log:*)"], directories: [resolve("/home/jw/site")] },
          { rules: ["Bash(git:*)"], directories: [] },
          { rules: [], directories: [], commandApproval: "read-only" },
        ],
      },
      context,
    );

    expect(question).toEqual({
      text: "LarkCode wants to run `git log` in `~/site`. Not a read-only command. Allow it?",
      suggestions: [
        "Yes, this once",
        "Yes, and always allow `Bash(git log:*)` and the folder `~/site` in this project",
        "Yes, and always allow every `git` command (`git *`) in this project",
        "Yes, and always allow commands that only read in this project",
        "No",
      ],
    });
  });

  it("leaves out always when an ask rule asked", () => {
    const question = permissionQuestion(
      {
        request: { tool: "run", cwd: resolve("/work/app"), command: ["git", "push"] },
        reason: "Asks by the rule Bash(git push:*)",
        rule: "Bash(git push:*)",
        always: [{ rules: ["Bash(git push:*)"], directories: [] }],
      },
      context,
    );

    expect(question.suggestions).toEqual(["Yes, this once", "No"]);
  });
});

describe("permissionAnswer", () => {
  const suggestions = ["Yes, this once", "Yes, and always allow A", "Yes, and always allow B", "No"];

  it("reads each suggestion, an empty answer and a typed answer", () => {
    expect(permissionAnswer("Yes, this once", suggestions)).toEqual({ kind: "once" });
    expect(permissionAnswer(suggestions[1] ?? "", suggestions)).toEqual({ kind: "always", choice: 0 });
    expect(permissionAnswer(suggestions[2] ?? "", suggestions)).toEqual({ kind: "always", choice: 1 });
    expect(permissionAnswer("No", suggestions)).toEqual({ kind: "deny" });
    expect(permissionAnswer("", suggestions)).toEqual({ kind: "deny" });
    expect(permissionAnswer("use the other folder", suggestions)).toEqual({
      kind: "deny",
      note: "use the other folder",
    });
  });
});

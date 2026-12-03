import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approve, checkWrite, initHarness, nextChunk, planSession, writeSpec } from "@larkcode/core";
import type { ModelProvider } from "@larkcode/providers";
import { fakeModelServer, scriptedProvider } from "@larkcode/providers/testing";
import type { NotificationName, NotificationParams } from "@larkcode/rpc";
import { DEFAULT_SETUP_MODELS, type Role } from "@larkcode/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionService, type SessionService } from "./session-service.js";

const A = "export const a = 1;\n";
const B = 'import { a } from "./a.mjs";\nexport const b = a + 1;\n';
const A_FUNCTION = "export function a() {\n  return 1;\n}\n";

const SPEC_DRAFT = {
  title: "Two constants",
  goal: "Export a and b.",
  design: "- `src/a.mjs` exports `a`; `src/b.mjs` exports `b`.",
  assumptions: [],
  outOfScope: [],
  decisions: [],
  checks: {},
};
const NO_QUESTIONS = { questions: [] };
const ANSWER_KEY = {
  files: [
    { path: "src/a.mjs", content: A },
    { path: "src/b.mjs", content: B },
  ],
};
const planned = (id: string, file: string, dependsOn: string[]) => ({
  id,
  title: `Add ${file}`,
  intent: `Adds ${file}.`,
  files: [file],
  dependsOn,
  verify: "Read the file.",
  boilerplate: false,
  intermediate: [],
});
const PLAN = { chunks: [planned("001", "src/a.mjs", []), planned("002", "src/b.mjs", ["001"])] };
const explanation = (file: string, endLine: number, hasNext: boolean) => ({
  summary: `Adds ${file}.`,
  annotations: [{ file, range: { startLine: 1, endLine }, kind: "block", text: "What this does." }],
  whyNotes: [],
  next: hasNext ? { summary: "More code.", connectsVia: "the exports" } : null,
});

/** A provider per role, each answering with its own scripted replies in order. */
function models(replies: Partial<Record<Role, unknown[]>>): (role: Role) => ModelProvider {
  const providers = new Map<Role, ModelProvider>();
  return (role) => {
    const existing = providers.get(role);
    if (existing) return existing;
    const { provider } = scriptedProvider((replies[role] ?? []).map((reply) => JSON.stringify(reply)));
    providers.set(role, provider);
    return provider;
  };
}

const dirs: string[] = [];
const services: SessionService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-desktop-"));
  dirs.push(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "--quiet");
  git("config", "user.name", "Test User");
  git("config", "user.email", "test@example.com");
  await writeFile(join(dir, "README.md"), "# demo\n");
  git("add", "README.md");
  git("commit", "--quiet", "-m", "first");
  return dir;
}

type Sent = { [N in NotificationName]: { name: N; params: NotificationParams<N> } }[NotificationName];

function start(root: string, replies: Partial<Record<Role, unknown[]>>, onSent: (sent: Sent) => void = () => {}) {
  const sent: Sent[] = [];
  const service = createSessionService({
    projectRoot: root,
    env: async () => process.env,
    providerFor: models(replies),
    trustFile: join(root, "..", "trusted-endpoints.json"),
    notify: (name, params) => {
      // The service only ever sends a name together with that name's params.
      const notification = { name, params } as Sent;
      sent.push(notification);
      onSent(notification);
    },
  });
  services.push(service);
  return { handlers: service.handlers, sent, service };
}

/**
 * Runs init, spec, approve, plan and approve, so chunk 001 is presented. In `pro` mode (the default) quizzes are off,
 * so it waits at AWAIT_DECISION; in `learn` mode it waits at QUIZ.
 */
async function presentFirstChunk(
  root: string,
  extra: Partial<Record<Role, unknown[]>> = {},
  mode: "learn" | "pro" = "pro",
) {
  const session = start(root, {
    planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
    chunker: [PLAN, ...(extra.chunker ?? [])],
    explainer: [explanation("src/a.mjs", 1, true), ...(extra.explainer ?? [])],
    quizmaster: extra.quizmaster ?? [],
  });
  const { handlers } = session;
  await handlers["session.init"]({ mode });
  await handlers["session.writeSpec"]({ request: "export two constants" });
  await handlers["session.approve"]({});
  await handlers["session.plan"]({});
  const presented = await handlers["session.approve"]({});
  return { ...session, presented };
}

describe("the desktop session service", () => {
  it("shows the mode's layout preset, and saves another layout to config.json", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    const setUp = await handlers["session.init"]({ mode: "pro" });
    expect(setUp.view.harness?.layout).toEqual({ preset: "pro" });

    const saved = await handlers["session.saveLayout"]({ layout: { preset: "custom", dock: { grid: {} } } });

    expect(saved.view.harness?.layout).toEqual({ preset: "custom", dock: { grid: {} } });
    expect(saved.notices).toEqual(["Saved this layout to the project's .harness/config.json."]);
    const config = JSON.parse(await readFile(join(root, ".harness", "config.json"), "utf8"));
    expect(config.layout).toEqual({ preset: "custom", dock: { grid: {} } });
  });

  it("sets every role to the chosen provider's default model, and says when its key is missing", async () => {
    const root = await repo();
    const service = createSessionService({
      projectRoot: root,
      env: async () => ({ PATH: process.env.PATH }),
      trustFile: join(root, "..", "trusted-endpoints.json"),
      notify: () => {},
    });
    services.push(service);

    const setUp = await service.handlers["session.init"]({ mode: "learn", provider: "openai" });

    expect(setUp.view.harness?.settings.models.planner).toEqual({
      provider: "openai",
      model: DEFAULT_SETUP_MODELS.openai,
    });
    expect(setUp.view.harness?.settings.models.quizmaster?.provider).toBe("openai");
    expect(setUp.notices).toEqual([
      "Set up LarkCode in this project (mode: learn).",
      `Every role uses openai:${DEFAULT_SETUP_MODELS.openai}; change models in Settings….`,
      "Add your OPENAI_API_KEY under API keys… before you ask for a spec.",
    ]);
  });

  it("sets every role to a provider's China endpoint for region china, and refuses it where there is none", async () => {
    const root = await repo();
    const service = createSessionService({
      projectRoot: root,
      env: async () => ({ PATH: process.env.PATH, ZAI_API_KEY: "zai" }),
      trustFile: join(root, "..", "trusted-endpoints.json"),
      notify: () => {},
    });
    services.push(service);

    await expect(
      service.handlers["session.init"]({ mode: "pro", provider: "deepseek", region: "china" }),
    ).rejects.toThrow(/deepseek has no mainland-China endpoint/);
    const setUp = await service.handlers["session.init"]({ mode: "pro", provider: "glm", region: "china" });

    expect(setUp.view.harness?.settings.models.explainer).toEqual({
      provider: "glm",
      model: DEFAULT_SETUP_MODELS.glm,
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    });
    expect(setUp.notices).toEqual([
      "Set up LarkCode in this project (mode: pro).",
      `Every role uses glm:${DEFAULT_SETUP_MODELS.glm}; change models in Settings….`,
    ]);
  });

  it("shows the project's settings and saves changed ones to config.json", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    const setUp = await handlers["session.init"]({ mode: "pro" });
    expect(setUp.notices).toContain("Choose a model for each role in Settings… before you ask for a spec.");
    const settings = setUp.view.harness?.settings;
    expect(settings).toMatchObject({ depth: "brief", quiz: { mode: "off" }, manualTests: { mode: "off" } });
    if (!settings) throw new Error("expected settings");

    const changed = { ...settings, quiz: { ...settings.quiz, mode: "gated" as const } };
    const saved = await handlers["session.saveSettings"]({ settings: changed });

    expect(saved.view.harness?.settings).toEqual(changed);
    expect(saved.notices).toEqual(["Saved the settings to the project's .harness/config.json. Quiz: off → gated."]);
    const config = JSON.parse(await readFile(join(root, ".harness", "config.json"), "utf8"));
    expect(config).toMatchObject({ mode: "pro", quiz: { mode: "gated" } });

    const again = await handlers["session.saveSettings"]({ settings: changed });
    expect(again.notices).toEqual(["Nothing changed in the settings."]);
  });

  it("tests each saved model with a sample prompt and reports which passed", async () => {
    const root = await repo();
    const validPlan = JSON.stringify({
      steps: [
        { title: "Write it", intent: "Reverse the words.", kind: "code", estLines: 10 },
        { title: "Test it", intent: "Check the reversal.", kind: "test", estLines: 12 },
      ],
    });
    const server = fakeModelServer(() => validPlan);
    const progress: string[] = [];
    const service = createSessionService({
      projectRoot: root,
      env: async () => ({ ANTHROPIC_API_KEY: "sk-test" }),
      notify: (name, params) => {
        if (name === "session.progress" && "message" in params) progress.push(params.message);
      },
      trustFile: join(root, "..", `${Date.now()}-trusted.json`),
      fetch: server.fetch,
    });
    services.push(service);
    const { handlers } = service;

    await expect(handlers["session.checkModels"]({})).rejects.toThrow(/No \.harness\//);
    const setUp = await handlers["session.init"]({ mode: "pro" });
    await expect(handlers["session.checkModels"]({})).rejects.toThrow(/No models are set yet/);

    const settings = setUp.view.harness?.settings;
    if (!settings) throw new Error("expected settings");
    const claude = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;
    const models = { planner: claude, chunker: claude, explainer: { provider: "openai", model: "gpt-5.5" } } as const;
    await handlers["session.saveSettings"]({ settings: { ...settings, models } });

    const results = await handlers["session.checkModels"]({});

    expect(progress).toEqual(["Testing 2 models with a sample planner prompt..."]);
    expect(results).toEqual([
      {
        model: "anthropic:claude-sonnet-5-5",
        roles: ["planner", "chunker"],
        passed: true,
        details: [expect.stringMatching(/^Valid output on the first try \(\d+ tokens in, \d+ out\)\.$/)],
      },
      {
        model: "openai:gpt-5.5",
        roles: ["explainer"],
        passed: false,
        details: [expect.stringMatching(/OPENAI_API_KEY/)],
      },
    ]);
  });

  it("asks before a project's custom endpoint gets an API key, and stops when the user says no", async () => {
    const root = await repo();
    const confirmEndpoint = vi.fn(async () => false);
    const service = createSessionService({
      projectRoot: root,
      env: async () => ({ ...process.env, MY_KEY: "sk-secret" }),
      notify: () => {},
      trustFile: join(root, "..", `${Date.now()}-trusted.json`),
      confirmEndpoint,
    });
    services.push(service);
    await service.handlers["session.init"]({ mode: "pro" });
    const configPath = join(root, ".harness", "config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    const model = { provider: "openai-compatible", model: "m", baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "MY_KEY" };
    await writeFile(configPath, JSON.stringify({ ...config, models: { planner: model } }));

    await expect(service.handlers["session.writeSpec"]({ request: "x" })).rejects.toThrow(
      /Didn't send your MY_KEY API key/,
    );
    expect(confirmEndpoint).toHaveBeenCalledWith({ baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "MY_KEY" });
  });

  it("reads API keys from the environment afresh for each action", async () => {
    const root = await repo();
    const env = vi.fn(async () => ({ ...process.env }));
    const service = createSessionService({
      projectRoot: root,
      env,
      notify: () => {},
      trustFile: join(root, "..", "t.json"),
    });
    services.push(service);
    await service.handlers["session.init"]({ mode: "pro" });
    // No model configured: the spec step fails, but only after asking for the environment.
    await service.handlers["session.writeSpec"]({ request: "x" }).catch(() => undefined);
    await service.handlers["session.writeSpec"]({ request: "x" }).catch(() => undefined);
    expect(env.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("shows a folder without .harness/ as not set up", async () => {
    const root = await repo();
    const { handlers } = start(root, {});

    const view = await handlers["session.getView"]({});

    expect(view).toEqual({
      projectRoot: root,
      projectName: expect.stringMatching(/^larkcode-desktop-/),
      harness: null,
    });
  });

  it("drives the whole loop: init, spec, plan, every chunk, then back", async () => {
    const root = await repo();
    const { handlers, sent } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
      chunker: [PLAN],
      explainer: [explanation("src/a.mjs", 1, true), explanation("src/b.mjs", 2, false)],
    });

    const init = await handlers["session.init"]({ mode: "pro" });
    expect(init.view.harness).toMatchObject({ phase: "SPEC", mode: "pro", request: null });

    const spec = await handlers["session.writeSpec"]({ request: "export two constants" });
    expect(spec.notices).toEqual(["Wrote the spec: Two constants. Read it in the Spec panel, then approve it."]);
    expect(spec.view.harness).toMatchObject({ phase: "SPEC_REVIEW", spec: expect.stringContaining("Two constants") });

    expect((await handlers["session.approve"]({})).view.harness?.phase).toBe("ANSWER_KEY");

    const plan = await handlers["session.plan"]({});
    expect(plan.notices).toEqual(["Wrote the plan: 2 chunks. Look it over, then approve it."]);
    expect(plan.view.harness?.plan.chunks.map((c) => c.id)).toEqual(["001", "002"]);

    const first = await handlers["session.approve"]({});
    expect(first.notices).toEqual(["Approved the plan (2 chunks)."]);
    expect(first.view.harness).toMatchObject({
      phase: "AWAIT_DECISION",
      chunkId: "001",
      presented: { position: 1, total: 2, files: [{ file: "src/a.mjs", content: A }] },
    });
    expect(await readFile(join(root, "src/a.mjs"), "utf8")).toBe(A);

    const second = await handlers["session.approve"]({});
    expect(second.notices).toEqual(["Approved chunk 001."]);
    expect(second.view.harness?.presented?.chunk.id).toBe("002");
    expect(second.view.harness?.presented?.files).toEqual([{ file: "src/b.mjs", content: B }]);

    const done = await handlers["session.approve"]({});
    expect(done.notices).toEqual(["Approved chunk 002.", "That was the last chunk: the whole plan is built."]);
    expect(done.view.harness).toMatchObject({ phase: "DONE", presented: null });

    const back = await handlers["session.back"]({ discardEdits: false });
    expect(back.notices).toEqual(["Chunk 002 (Add src/b.mjs) is waiting for your decision again."]);
    expect(back.view.harness?.phase).toBe("AWAIT_DECISION");

    expect(sent.map((s) => s.params)).toContainEqual({ message: "Planning the chunks..." });
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Explaining it..." });
  });

  it("resumes a session run in Claude Code, with the edits Claude was allowed to make", async () => {
    const root = await repo();
    // The Claude Code half: the plugin's commands run the CLI, which makes these core calls.
    const providerFor = models({
      planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
      chunker: [PLAN],
      explainer: [explanation("src/a.mjs", 1, true)],
    });
    await initHarness(root, { mode: "pro" });
    await writeSpec(root, { kind: "request", request: "export two constants" }, { providerFor });
    await approve(root);
    await planSession(root, { providerFor, env: process.env });
    await approve(root);
    await nextChunk(root, { providerFor, env: process.env });
    const edited = `// The first constant.\n${A}`;
    expect(await checkWrite(root, { path: join(root, "src", "a.mjs"), content: edited })).toEqual({ allowed: true });
    await writeFile(join(root, "src", "a.mjs"), edited);
    expect((await checkWrite(root, { path: join(root, "src", "b.mjs"), content: B })).allowed).toBe(false);

    const { handlers } = start(root, {
      reconciler: [
        {
          items: [
            {
              hunks: ["h1"],
              category: "style",
              summary: "Adds a comment.",
              confidence: 0.9,
              convention: "Comment each constant.",
            },
          ],
        },
      ],
      // Chunk 002 is rewritten to fit the user's edit, as it no longer matches the plan exactly.
      chunker: [{ files: [{ path: "src/b.mjs", content: B }] }],
      explainer: [explanation("src/b.mjs", 2, false)],
    });

    const view = await handlers["session.getView"]({});
    expect(view.harness).toMatchObject({
      phase: "AWAIT_DECISION",
      chunkId: "001",
      presented: { position: 1, total: 2, chunk: { id: "001" } },
    });
    const approved = await handlers["session.approve"]({});
    expect(approved.notices[0]).toBe("Approved chunk 001.");
    expect(await readFile(join(root, "src", "a.mjs"), "utf8")).toBe(edited);
    expect(await readFile(join(root, ".harness", "conventions.md"), "utf8")).toContain("Comment each constant.");
    expect(approved.view.harness?.presented?.chunk.id).toBe("002");
  });

  it("asks the planner's clarifying questions and waits for the answers", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const answered: Promise<unknown>[] = [];
    const { handlers, sent } = start(
      root,
      { planner: [{ questions: ["Which language?"] }, SPEC_DRAFT] },
      (notification) => {
        if (notification.name !== "session.question" || !handlersRef) return;
        const { questionId } = notification.params;
        answered.push(handlersRef["session.answerQuestion"]({ questionId, answer: "JavaScript" }));
      },
    );
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });

    await handlers["session.writeSpec"]({ request: "export two constants" });

    await expect(Promise.all(answered)).resolves.toEqual([null]);
    expect(sent).toContainEqual({
      name: "session.question",
      params: { questionId: "q1", question: "Which language?" },
    });
    expect(await readFile(join(root, ".harness", "spec.md"), "utf8")).toContain("Two constants");
  });

  it("rejects a chunk and presents a different approach", async () => {
    const root = await repo();
    const alternative = {
      approach: "A function instead of a constant.",
      title: "Add a as a function",
      intent: "Declares a with the function keyword.",
      files: [{ path: "src/a.mjs", content: A_FUNCTION }],
    };
    const { handlers } = await presentFirstChunk(root, {
      chunker: [alternative],
      explainer: [explanation("src/a.mjs", 3, true)],
    });

    const result = await handlers["session.reject"]({ reason: "too plain", discardEdits: false });

    expect(result.notices).toEqual(["Rejected chunk 001 and took it out of your files."]);
    expect(result.view.harness).toMatchObject({
      phase: "AWAIT_DECISION",
      presented: { chunk: { source: "alternative" }, files: [{ file: "src/a.mjs", content: A_FUNCTION }] },
    });
    expect(result.view.harness?.plan.chunks[0]?.attempts).toEqual([expect.objectContaining({ reason: "too plain" })]);
  });

  it("keeps a decision and reports the failure when the step after it fails", async () => {
    const root = await repo();
    // The explainer never gives a valid explanation of chunk 002, so presenting it fails after chunk 001 is approved.
    const { handlers } = await presentFirstChunk(root, { explainer: ["not an explanation", "still not", "nope"] });

    const result = await handlers["session.approve"]({});

    expect(result.notices[0]).toBe("Approved chunk 001.");
    expect(result.notices.at(-1)).toBe("Your approval is saved. Use Next to try again.");
    expect(result.view.harness?.plan.chunks[0]?.status).toBe("approved");
  });

  it("gates a chunk on its quiz, keeping the open round's answers out of the view until it is graded", async () => {
    const root = await repo();
    const question = {
      kind: "multiple-choice",
      prompt: "What is a?",
      concept: "constants",
      choices: ["1", "2"],
      correct: 0,
      explanation: "a is 1.",
    };
    const retry = { ...question, prompt: "What does a hold?", choices: ["2", "1"], correct: 1 };
    const { handlers, presented, sent } = await presentFirstChunk(
      root,
      {
        quizmaster: [
          { reexplanation: null, questions: [question] },
          { reexplanation: "a is a name for the number 1.", questions: [retry] },
        ],
      },
      "learn",
    );
    expect(presented.view.harness).toMatchObject({
      phase: "QUIZ",
      presented: { chunk: { id: "001" } },
      quiz: { mode: "gated", passThreshold: 0.8, rounds: [] },
    });
    await expect(handlers["session.skipQuiz"]({})).rejects.toThrow(/quiz to pass/);

    const started = await handlers["session.startQuiz"]({});
    expect(started.notices).toEqual(["Answer the questions in the Quiz panel."]);
    expect(started.view.harness?.quiz?.rounds).toEqual([
      {
        graded: false,
        reexplanation: null,
        questions: [{ kind: "multiple-choice", prompt: "What is a?", concept: "constants", choices: ["1", "2"] }],
      },
    ]);
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Writing the quiz..." });

    const failed = await handlers["session.submitQuiz"]({ answers: ["B"] });
    expect(failed.notices).toEqual(["Not passed yet: 0%, and 80% passes. Ask for new questions in the Quiz panel."]);
    expect(failed.view.harness?.quiz?.rounds[0]).toMatchObject({
      graded: true,
      questions: [question],
      result: { passed: false },
    });

    await handlers["session.startQuiz"]({});
    const passed = await handlers["session.submitQuiz"]({ answers: ["B"] });
    expect(passed.notices).toEqual(["You passed the quiz (100%). Approve the chunk when you're ready."]);
    expect(passed.view.harness).toMatchObject({ phase: "AWAIT_DECISION", quiz: { rounds: [{}, { graded: true }] } });
    expect(passed.view.harness?.quiz?.rounds[1]?.reexplanation).toBe("a is a name for the number 1.");
  });

  it("walks the gated manual tests from the panel: written, checked off, then the chunk approved", async () => {
    const root = await repo();
    const tests = {
      note: null,
      tests: [
        {
          title: "a is 1",
          steps: ["Run node -e 'import(\"./src/a.mjs\").then(m => console.log(m.a))'"],
          expected: "1",
        },
      ],
    };
    const { handlers, sent } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
      chunker: [PLAN],
      explainer: [explanation("src/a.mjs", 1, true), tests, explanation("src/b.mjs", 2, false)],
    });
    await handlers["session.init"]({ mode: "pro" });
    const configPath = join(root, ".harness", "config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    await writeFile(configPath, JSON.stringify({ ...config, manualTests: { mode: "gated" } }));
    await handlers["session.writeSpec"]({ request: "export two constants" });
    await handlers["session.approve"]({});
    await handlers["session.plan"]({});
    const presented = await handlers["session.approve"]({});
    expect(presented.view.harness).toMatchObject({
      phase: "VERIFY",
      manualTests: { mode: "gated", note: null, tests: [], isWritten: false },
    });
    await expect(handlers["session.approve"]({})).rejects.toThrow(/manual tests to check off/);

    const started = await handlers["session.startManualTests"]({});
    expect(started.notices).toEqual(["Try each test in the Manual tests panel and check it off when it works."]);
    expect(started.view.harness?.manualTests).toMatchObject({
      isWritten: true,
      tests: [{ title: "a is 1", checked: false }],
    });
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Writing manual tests..." });

    const checked = await handlers["session.checkManualTests"]({ numbers: [1], checked: true });
    expect(checked.view.harness?.manualTests?.tests[0]?.checked).toBe(true);
    const approved = await handlers["session.approve"]({});
    expect(approved.view.harness).toMatchObject({ phase: "VERIFY", chunkId: "002" });
  });

  it("explains the presented chunk again", async () => {
    const root = await repo();
    const again = { ...explanation("src/a.mjs", 1, true), summary: "Another way to see src/a.mjs." };
    const { handlers } = await presentFirstChunk(root, { explainer: [again] });

    const result = await handlers["session.reexplain"]({ focus: "why a constant" });

    expect(result.notices).toEqual(["Explained the chunk again: see the Description panel."]);
    expect(result.view.harness?.presented?.chunk.summary).toBe("Another way to see src/a.mjs.");
  });

  it("runs one action at a time", async () => {
    const root = await repo();
    const { handlers } = start(root, {});

    const first = handlers["session.init"]({ mode: "learn" });
    const second = handlers["session.init"]({ mode: "learn" });

    await expect(second).rejects.toThrow("LarkCode is still working on the last step");
    await expect(first).resolves.toMatchObject({ view: { harness: { phase: "SPEC" } } });
  });

  it("cancels the action in progress", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const { handlers } = start(root, { planner: [{ questions: ["Which language?"] }] }, (notification) => {
      if (notification.name === "session.question") void handlersRef?.["session.cancel"]({});
    });
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });

    await expect(handlers["session.writeSpec"]({ request: "export two constants" })).rejects.toThrow("Cancelled.");
    expect((await handlers["session.getView"]({})).harness?.phase).toBe("SPEC");
  });

  it("refuses an answer to a question that isn't waiting", async () => {
    const root = await repo();
    const { handlers } = start(root, {});

    await expect(handlers["session.answerQuestion"]({ questionId: "q9", answer: "yes" })).rejects.toThrow(
      "That question is no longer waiting for an answer.",
    );
  });

  it("passes core's errors through for the user", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    await handlers["session.init"]({ mode: "learn" });

    await expect(handlers["session.approve"]({})).rejects.toThrow(
      "Can't approve anything now: the session is at SPEC.",
    );
  });
});

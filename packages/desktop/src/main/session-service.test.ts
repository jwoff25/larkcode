import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approve,
  checkWrite,
  foldRequests,
  HarnessStore,
  initHarness,
  nextChunk,
  planSession,
  projectStateDir,
  recordChatTurn,
  splitAtSummary,
  writeSpec,
} from "@larkcode/core";
import { type ModelProvider, ProviderRequestError, type TextRequest } from "@larkcode/providers";
import { fakeModelServer, scriptedProvider } from "@larkcode/providers/testing";
import type { NotificationName, NotificationParams } from "@larkcode/rpc";
import { type ChatTurn, DEFAULT_SETUP_MODELS, type Role } from "@larkcode/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadyStep } from "./ready-notice.js";
import type { SessionHandlers } from "./session-service.js";
import {
  createSessionService,
  EXPLAIN_MODE_ACCESS,
  type SessionMethod,
  type SessionService,
  type SessionServiceOptions,
} from "./session-service.js";

const A = "export const a = 1;\n";
const B = 'import { a } from "./a.mjs";\nexport const b = a + 1;\n';
const A_FUNCTION = "export function a() {\n  return 1;\n}\n";

const SPEC_DRAFT = {
  title: "Two constants",
  description: "Export a and b.",
  background: "Needed for a demo.",
  techStack: [],
  userRequirements: ["A user can run it."],
  functionalRequirements: ["It works."],
  diagrams: [{ kind: "architecture", title: "Parts", caption: "The parts.", mermaid: "flowchart LR\n  main --> sum" }],
  risks: [],
  assumptions: [],
  outOfScope: [],
  decisions: [],
  checks: {},
};
const NO_QUESTIONS = { questions: [] };
/** A 1×1 PNG, base64-encoded. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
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
  unitTests: [],
  fileSummaries: [{ file, summary: `Holds ${file}.`, before: null }],
  next: hasNext ? { summary: "More code.", connectsVia: "the exports" } : null,
});

/** A scripted reply that stands for a call the model's API fails. */
const API_DOWN = "the API is down";

/** A provider per role, each answering with its own scripted replies in order; `requests` collects what each was sent. */
function models(
  replies: Partial<Record<Role, unknown[]>>,
  requests = new Map<Role, TextRequest[]>(),
): (role: Role) => ModelProvider {
  const providers = new Map<Role, ModelProvider>();
  return (role) => {
    const existing = providers.get(role);
    if (existing) return existing;
    const scripted = scriptedProvider((replies[role] ?? []).map((reply) => JSON.stringify(reply)));
    requests.set(role, scripted.requests);
    // Looking around the project gets no tools and a logic review no problems, so tests script only the answers.
    const automatic: Record<string, string> = { explore: '{"tools":[]}', logic_review: '{"problems":[]}' };
    const provider: ModelProvider = {
      ...scripted.provider,
      generateText: (request) => {
        const text = automatic[request.json?.name ?? ""];
        if (text === undefined) {
          return scripted.provider.generateText(request).then((reply) => {
            if (reply.text === JSON.stringify(API_DOWN)) throw new ProviderRequestError("fake:model", API_DOWN);
            return reply;
          });
        }
        return Promise.resolve({ text, usage: {}, finishReason: "stop", warnings: [] });
      },
    };
    providers.set(role, provider);
    return provider;
  };
}

const dirs: string[] = [];
const services: SessionService[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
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

function start(
  root: string,
  replies: Partial<Record<Role, unknown[]>>,
  onSent: (sent: Sent) => void = () => {},
  running: Pick<SessionServiceOptions, "terminals" | "listProcesses"> = {},
) {
  const sent: Sent[] = [];
  const ready: ReadyStep[] = [];
  const onStart = vi.fn();
  const requests = new Map<Role, TextRequest[]>();
  const service = createSessionService({
    projectRoot: root,
    env: async () => process.env,
    providerFor: models(replies, requests),
    trustFile: join(root, "..", "trusted-endpoints.json"),
    onStart,
    onReady: (step) => ready.push(step),
    notify: (name, params) => {
      // The service only ever sends a name together with that name's params.
      const notification = { name, params } as Sent;
      sent.push(notification);
      onSent(notification);
    },
    ...running,
  });
  services.push(service);
  // These tests script the answer key and a plan cut from it, so every project they set up plans that way.
  const handlers: typeof service.handlers = {
    ...service.handlers,
    "session.init": async (params) => {
      const result = await service.handlers["session.init"](params);
      await useAnswerKey(root);
      return result;
    },
  };
  return { handlers, sent, ready, onStart, requests, service: { ...service, handlers } };
}

/** Sets the project to plan from an answer key (`chunking: "answer-key"`). */
async function useAnswerKey(root: string): Promise<void> {
  const store = new HarnessStore(root);
  await store.writeConfig({ ...(await store.readConfig()), chunking: "answer-key" });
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
    reconciler: extra.reconciler ?? [],
  });
  const { handlers } = session;
  await handlers["session.init"]({ mode });
  await handlers["session.writeSpec"]({ request: "export two constants" });
  await handlers["session.approve"]({});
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
    expect(saved.notices).toEqual(["Saved this layout for this project."]);
    const config = JSON.parse(await readFile(join(projectStateDir(root), "config.json"), "utf8"));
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
      "Created .gitignore ignoring .env, .env.*, .envrc, node_modules/, .DS_Store, !.env.example",
      "Set up LarkCode in this project (mode: learn).",
      `Every role uses openai:${DEFAULT_SETUP_MODELS.openai}; change models in Settings….`,
      "Add your OPENAI_API_KEY under API keys… before you ask for an HLD.",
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
      "Created .gitignore ignoring .env, .env.*, .envrc, node_modules/, .DS_Store, !.env.example",
      "Set up LarkCode in this project (mode: pro).",
      `Every role uses glm:${DEFAULT_SETUP_MODELS.glm}; change models in Settings….`,
    ]);
  });

  it("shows the project's settings and saves changed ones to config.json", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    const setUp = await handlers["session.init"]({ mode: "pro" });
    expect(setUp.notices).toContain("Choose a model for each role in Settings… before you ask for an HLD.");
    const settings = setUp.view.harness?.settings;
    expect(settings).toMatchObject({ depth: "brief", quiz: { mode: "off" }, manualTests: { mode: "off" } });
    if (!settings) throw new Error("expected settings");

    const changed = { ...settings, quiz: { ...settings.quiz, mode: "gated" as const } };
    const saved = await handlers["session.saveSettings"]({ settings: changed });

    expect(saved.view.harness?.settings).toEqual(changed);
    expect(saved.notices).toEqual(["Saved the project's settings. Quiz: off → gated."]);
    const config = JSON.parse(await readFile(join(projectStateDir(root), "config.json"), "utf8"));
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
        // Sub-steps (keyed) are covered elsewhere; this is about the step's own lines.
        if (name === "session.progress" && "message" in params && !("key" in params)) progress.push(params.message);
      },
      trustFile: join(root, "..", `${Date.now()}-trusted.json`),
      fetch: server.fetch,
    });
    services.push(service);
    const { handlers } = service;

    await expect(handlers["session.checkModels"]({})).rejects.toThrow(/LarkCode isn't set up in/);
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

  it("lists a provider's models, without the command line's advice when the key is missing", async () => {
    const root = await repo();
    const service = createSessionService({
      projectRoot: root,
      env: async () => ({ OPENAI_API_KEY: "sk-test" }),
      notify: () => {},
      trustFile: join(root, "..", `${Date.now()}-trusted.json`),
      fetch: async (url) =>
        String(url).startsWith("https://api.openai.com/")
          ? Response.json({ data: [{ id: "gpt-5.5" }] })
          : Response.json({ google: { models: { g: { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" } } } }),
    });
    services.push(service);
    const list = service.handlers["session.listModels"];

    expect(await list({ provider: "openai" })).toEqual({
      models: [{ id: "gpt-5.5", name: "gpt-5.5", contextWindow: null }],
      from: "account",
      problem: null,
    });
    expect(await list({ provider: "google" })).toEqual({
      models: [{ id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", contextWindow: null }],
      from: "catalog",
      problem: "google needs an API key, but GOOGLE_GENERATIVE_AI_API_KEY is not set.",
    });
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
    const configPath = join(projectStateDir(root), "config.json");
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

  it("shows a folder LarkCode has no state for as not set up", async () => {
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
    const { handlers, sent, ready } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
      chunker: [PLAN],
      explainer: [explanation("src/a.mjs", 1, true), explanation("src/b.mjs", 2, false)],
    });

    const init = await handlers["session.init"]({ mode: "pro" });
    expect(init.view.harness).toMatchObject({ phase: "SPEC", mode: "pro", request: null });

    const spec = await handlers["session.writeSpec"]({ request: "export two constants" });
    expect(spec.notices).toEqual([
      "Wrote the HLD: **Two constants**. Read it in the Plan tab, then approve it, or tell me what to change.",
    ]);
    expect(spec.view.harness).toMatchObject({ phase: "SPEC_REVIEW", spec: expect.stringContaining("Two constants") });

    // Approving the HLD writes the LLD in the same step.
    const plan = await handlers["session.approve"]({});
    expect(plan.notices).toEqual([
      "Approved the HLD.",
      "Wrote the LLD: 2 chunks. Look it over in the Plan tab, then approve it.",
    ]);
    expect(plan.view.harness?.phase).toBe("PLAN_REVIEW");
    expect(plan.view.harness?.plan.chunks.map((c) => c.id)).toEqual(["001", "002"]);

    const first = await handlers["session.approve"]({});
    expect(first.notices).toEqual([
      "Approved the LLD (2 chunks).",
      "**Add src/a.mjs** (1 of 2) is in your files. Review it in the Changes tab, then approve it, reject it or go back.",
    ]);
    expect(first.view.harness).toMatchObject({
      phase: "AWAIT_DECISION",
      chunkId: "001",
      presented: { position: 1, total: 2, files: [{ file: "src/a.mjs", content: A }] },
    });
    expect(await readFile(join(root, "src/a.mjs"), "utf8")).toBe(A);

    const second = await handlers["session.approve"]({});
    expect(second.notices).toEqual([
      "Approved **Add src/a.mjs**.",
      "**Add src/b.mjs** (2 of 2) is in your files. Review it in the Changes tab, then approve it, reject it or go back.",
    ]);
    expect(second.view.harness?.presented?.chunk.id).toBe("002");
    expect(second.view.harness?.presented?.files).toEqual([{ file: "src/b.mjs", content: B }]);

    const done = await handlers["session.approve"]({});
    expect(done.notices).toEqual(["Approved **Add src/b.mjs**.", "That was the last chunk: the whole plan is built."]);
    expect(done.view.harness).toMatchObject({ phase: "DONE", presented: null });

    const back = await handlers["session.back"]({ discardEdits: false });
    expect(back.notices).toEqual([
      "Showing **Add src/b.mjs**, which you approved. Press Next chunk to move on; the chunks after it come back as " +
        "you left them. If you change this chunk, the approved ones after it are written again and need approving again.",
    ]);
    expect(back.view.harness?.phase).toBe("AWAIT_DECISION");
    // Each design and new chunk is announced once; approvals, the end of the plan and an approved chunk reopened aren't.
    expect(ready).toEqual([
      { kind: "hld", title: "Two constants" },
      { kind: "lld", chunkCount: 2 },
      { kind: "chunk", title: "Add src/a.mjs", position: 1, total: 2 },
      { kind: "chunk", title: "Add src/b.mjs", position: 2, total: 2 },
    ]);

    const commits = await handlers["session.chunkCommits"]({});
    expect(commits.map((c) => [c.chunkId, c.title, c.files.map((f) => f.path)])).toEqual([
      ["002", "Add src/b.mjs", ["src/b.mjs"]],
      ["001", "Add src/a.mjs", ["src/a.mjs"]],
    ]);
    const first001 = commits[1]?.sha ?? "";
    const reverted = await handlers["session.revertCommit"]({ sha: first001 });
    expect(reverted.notices).toEqual([
      expect.stringMatching(/^Reverted \*\*Add src\/a\.mjs\*\* in src\/a\.mjs with a new commit \([0-9a-f]{7}\)\.$/),
    ]);
    await expect(readFile(join(root, "src/a.mjs"), "utf8")).rejects.toThrow(/ENOENT/);
    expect((await handlers["session.chunkCommits"]({}))[1]?.reverted).toBe("all");

    expect(sent.map((s) => s.params)).toContainEqual({ message: "Planning the chunks..." });
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Explaining it..." });
  });

  it("sends each sub-step of an approval live, and records it in the turn as one line updated in place", async () => {
    const root = await repo();
    const { handlers, sent } = await presentFirstChunk(root, { explainer: [explanation("src/b.mjs", 2, false)] });
    sent.length = 0;

    await handlers["session.approve"]({});

    const keyed = sent.flatMap((s) => (s.name === "session.progress" && s.params.key !== undefined ? [s.params] : []));
    const committing = keyed.filter((p) => p.message.startsWith("Committing the chunk to your branch"));
    expect(committing).toEqual([
      { key: expect.any(String), message: "Committing the chunk to your branch..." },
      {
        key: committing[0]?.key,
        message: expect.stringMatching(/^Committing the chunk to your branch: done in \d+s$/),
        done: true,
      },
    ]);
    expect(keyed).toContainEqual({
      key: expect.any(String),
      message: expect.stringMatching(/^Explainer \(.+\) answered in \d+s$/),
      done: true,
    });
    const turn = (await new HarnessStore(root).readChat()).turns.at(-1);
    const steps = turn?.steps.map((step) => step.text) ?? [];
    expect(steps.filter((text) => text.startsWith("Committing the chunk to your branch"))).toEqual([
      expect.stringMatching(/: done in \d+s$/),
    ]);
    // What LarkCode decided is a note: sent marked as one, and kept in the turn as text rather than a step.
    const approvedAsIs = "You didn't change the chunk's code, so I'm approving it as it is.";
    expect(keyed).toContainEqual({ key: expect.any(String), message: approvedAsIs, done: true, note: true });
    expect(turn?.steps).toContainEqual({ kind: "note", text: approvedAsIs });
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
    await useAnswerKey(root);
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
    expect(approved.notices[0]).toBe("Approved **Add src/a.mjs**.");
    expect(await readFile(join(root, "src", "a.mjs"), "utf8")).toBe(edited);
    expect(await readFile(join(projectStateDir(root), "conventions.md"), "utf8")).toContain("Comment each constant.");
    expect(approved.view.harness?.presented?.chunk.id).toBe("002");
  });

  describe("approving while the next chunk is still being written", () => {
    const item = (name: string, file: string) => ({
      kind: "function",
      name,
      file,
      action: "add",
      detail: `Exports ${name}.`,
    });
    const outlined = (id: string, name: string, dependsOn: string[]) => {
      const { intermediate: _, ...chunk } = planned(id, `src/${name}.mjs`, dependsOn);
      return { ...chunk, estLines: 2, items: [item(name, `src/${name}.mjs`)] };
    };
    const OUTLINE = {
      design: {
        overview: "Two constants.",
        fileStructure: "src/\n  a.mjs\n  b.mjs",
        diagrams: [
          ...SPEC_DRAFT.diagrams,
          { kind: "sequence", title: "Use", caption: "Use it.", mermaid: "sequenceDiagram\n  User->>main: 1" },
        ],
        dataSchemas: "Nothing is stored.",
      },
      chunks: [outlined("001", "a", []), outlined("002", "b", ["001"])],
    };
    const fileReply = (path: string, content: string) => ({ files: [{ path, content }] });

    /** A project showing chunk 001 of a just-in-time plan, opened with chunk 002's writer held until it is waited for. */
    async function reviewing(replies: Partial<Record<Role, unknown[]>>) {
      const session = await planApproved({ ...replies, held: 1, isFirstShown: true });
      await session.writing;
      return session;
    }

    /**
     * A project with an approved just-in-time plan, opened with the chunker's `held`th chunk held until the user waits
     * for it. `isFirstShown`: chunk 001 is on show already.
     */
    async function planApproved({
      held: heldCall,
      heldPrompt = "chunk_code",
      isFirstShown = false,
      ...replies
    }: Partial<Record<Role, unknown[]>> & {
      held: number;
      heldPrompt?: string;
      isFirstShown?: boolean;
    }) {
      const root = await repo();
      const providerFor = models({
        planner: [SPEC_DRAFT],
        chunker: [OUTLINE, fileReply("src/a.mjs", A)],
        explainer: [explanation("src/a.mjs", 1, true)],
      });
      await initHarness(root, { mode: "pro" });
      await writeSpec(root, { kind: "request", request: "export two constants" }, { providerFor });
      await approve(root);
      await planSession(root, { providerFor, env: process.env });
      await approve(root);
      if (isFirstShown) await nextChunk(root, { providerFor, env: process.env });

      const requests = new Map<Role, TextRequest[]>();
      const scripted = models(replies, requests);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let onWriting = () => {};
      const writing = new Promise<void>((resolve) => {
        onWriting = resolve;
      });
      let calls = 0;
      const sent: Array<{ name: string; params: unknown }> = [];
      const service = createSessionService({
        projectRoot: root,
        env: async () => process.env,
        trustFile: join(root, "..", "trusted-endpoints.json"),
        providerFor: (role) => ({
          ...scripted(role),
          generateText: async (request) => {
            if (role === "chunker" && request.json?.name === heldPrompt) calls += 1;
            if (role === "chunker" && request.json?.name === heldPrompt && calls === heldCall) {
              request.onReasoning?.("b needs a. ");
              onWriting();
              await held;
            }
            if (role === "chunker") request.onReasoning?.("Now I'm sure.");
            return scripted(role).generateText(request);
          },
        }),
        notify: (name, params) => {
          sent.push({ name, params });
          const waited = heldPrompt === "fix_plan" ? "I'm still planning" : "I started writing";
          if (name === "session.progress" && JSON.stringify(params).includes(waited)) release();
        },
      });
      services.push(service);
      return { root, handlers: service.handlers, requests, sent, writing, release };
    }

    describe("with an unrelated fix asked for meanwhile", () => {
      const move = (action: string, chunkId: string | null = null) => ({
        assessment: "The footer has nothing to do with this chunk.",
        route: "session",
        estimatedLines: 5,
        reply: "It will come as its own chunk at the end.",
        session: { action, chunkId, note: "The footer is wrong." },
        change: {
          title: "Fix the footer",
          brief: "The footer is wrong.",
          files: ["src/a.mjs"],
          verify: "Look.",
          checks: null,
        },
      });
      const {
        id: _id,
        dependsOn: _on,
        boilerplate: _is,
        ...FIX_PLAN
      } = {
        ...outlined("003", "a", []),
        title: "Put the footer right",
      };

      /** Chunk 001 on show, and a fix asked for in the chat whose planning is held until it is waited for. */
      async function fixAsked(replies: Partial<Record<Role, unknown[]>>) {
        const session = await planApproved({ ...replies, held: 1, heldPrompt: "fix_plan", isFirstShown: true });
        const asked = await session.handlers["session.chat"]({ message: "the footer is wrong", mode: "code" });
        await session.writing;
        return { ...session, asked };
      }

      it("leaves the chunk on show, goes on with the next one on approval, and adds the fix last", async () => {
        const { handlers, sent, release, asked } = await fixAsked({
          planner: [move("queue-fix")],
          chunker: [fileReply("src/b.mjs", B), { chunks: [FIX_PLAN] }, fileReply("src/a.mjs", A_FUNCTION)],
          explainer: [explanation("src/b.mjs", 2, false), explanation("src/a.mjs", 3, false)],
        });
        expect(asked.view.harness).toMatchObject({
          phase: "AWAIT_DECISION",
          chunkId: "001",
          waitingFixes: [{ id: "fix-1", title: "Fix the footer", place: null, asksPlace: true, isPlanned: false }],
        });
        expect(asked.notices[0]).toContain("**Add src/a.mjs** stays as it is");
        expect(asked.notices[0]).toContain("Should the fix be the next chunk or the last one?");

        const approved = await handlers["session.approve"]({});

        expect(approved.view.harness?.presented?.chunk.id).toBe("002");
        expect(approved.notices).toContainEqual(expect.stringContaining("I'm still planning **Fix the footer**"));
        expect(approved.view.harness?.plan.chunks).toHaveLength(2);

        release();
        await vi.waitFor(() => expect(sent.map(({ name }) => name)).toContain("session.updated"));
        const update = sent.find(({ name }) => name === "session.updated");
        const { view } = (update?.params ?? approved) as { view: typeof approved.view };
        expect(view.harness?.plan.chunks.map((c) => c.title)).toEqual([
          "Add src/a.mjs",
          "Add src/b.mjs",
          "Put the footer right",
        ]);
        expect(view.harness).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002", waitingFixes: [] });
        expect(view.harness?.chat.at(-1)?.reply[0]).toContain("added it to the plan as the last chunk");
      });

      it("waits for the planning when no other chunk is left, then writes the fix", async () => {
        const { root, handlers } = await fixAsked({
          planner: [move("queue-fix")],
          chunker: [fileReply("src/b.mjs", B), { chunks: [FIX_PLAN] }, fileReply("src/a.mjs", A_FUNCTION)],
          explainer: [explanation("src/b.mjs", 2, false), explanation("src/a.mjs", 3, false)],
        });
        await handlers["session.approve"]({});

        const last = await handlers["session.approve"]({});

        const steps = last.view.harness?.chat.at(-1)?.steps.map(({ text }) => text) ?? [];
        expect(steps).toContainEqual(expect.stringContaining("I'll write the code as soon as the planning is done"));
        expect(last.view.harness?.presented).toMatchObject({ position: 3, total: 3, chunk: { id: "003" } });
        expect(await readFile(join(root, "src", "a.mjs"), "utf8")).toBe(A_FUNCTION);
      });

      it("holds the next chunk for a fix the user wants first, and writes that one", async () => {
        const { handlers } = await fixAsked({
          planner: [move("queue-fix")],
          chunker: [fileReply("src/b.mjs", B), { chunks: [FIX_PLAN] }, fileReply("src/a.mjs", A_FUNCTION)],
          explainer: [explanation("src/b.mjs", 2, false), explanation("src/a.mjs", 3, true)],
        });
        const placed = await handlers["session.placeFix"]({ fixId: "fix-1", place: "next" });
        expect(placed.view.harness).toMatchObject({
          chunkId: "001",
          waitingFixes: [{ place: "next", asksPlace: false }],
        });

        const approved = await handlers["session.approve"]({});

        expect(approved.view.harness?.presented).toMatchObject({ position: 2, total: 3, chunk: { id: "003" } });
        expect(approved.view.harness?.plan.chunks.map((c) => c.id)).toEqual(["001", "003", "002"]);
        expect(approved.notices).toContain(
          "Planned **Put the footer right** and added it to the plan as the next chunk.",
        );
      });

      it("adds a fix that is planned already as soon as the user says where it goes, also in the chat", async () => {
        const { handlers, release, sent } = await fixAsked({
          planner: [move("queue-fix"), move("fix-last", "fix-1")],
          chunker: [fileReply("src/b.mjs", B), { chunks: [FIX_PLAN] }],
          explainer: [explanation("src/b.mjs", 2, false)],
        });
        release();
        await vi.waitFor(
          async () =>
            expect((await handlers["session.getView"]({})).harness?.waitingFixes).toMatchObject([{ isPlanned: true }]),
          10_000,
        );
        expect(sent.map(({ name }) => name)).not.toContain("session.updated");

        const answered = await handlers["session.chat"]({ message: "last please", mode: "code" });

        expect(answered.view.harness?.plan.chunks.map((c) => c.id)).toEqual(["001", "002", "003"]);
        expect(answered.view.harness).toMatchObject({ chunkId: "001", waitingFixes: [] });
      });

      it("gives Approve back when deciding about a message fails or is stopped", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { handlers, writing } = await planApproved({
          planner: [],
          chunker: [fileReply("src/b.mjs", B)],
          explainer: [explanation("src/b.mjs", 2, false)],
          held: 99,
          isFirstShown: true,
        });
        void writing;
        await expect(handlers["session.chat"]({ message: "the footer is wrong", mode: "code" })).rejects.toThrow();

        expect((await handlers["session.approve"]({})).view.harness?.presented?.chunk.id).toBe("002");
      });

      it("fixes it in the chunk on show after all when the user asks, and plans no chunk for it", async () => {
        const { handlers, release } = await fixAsked({
          planner: [move("queue-fix"), move("fix-chunk", "fix-1")],
          chunker: [
            fileReply("src/b.mjs", B),
            { approach: "Fixed.", title: "Add src/a.mjs", intent: "Exports a.", ...fileReply("src/a.mjs", A_FUNCTION) },
          ],
          explainer: [explanation("src/b.mjs", 2, false), explanation("src/a.mjs", 3, true)],
        });

        const fixed = await handlers["session.chat"]({ message: "no, fix it in this chunk", mode: "code" });
        release();

        expect(fixed.notices).toContain("**Fix the footer** is no longer a chunk of its own.");
        expect(fixed.view.harness).toMatchObject({ chunkId: "001", waitingFixes: [] });
        expect(fixed.view.harness?.plan.chunks[0]?.attempts).toMatchObject([{ kind: "fix" }]);
      });
    });

    describe("with a big request made meanwhile", () => {
      const asks = (place: "this-plan" | "next-plan" | null = null) => ({
        assessment: "A new feature.",
        route: "session",
        estimatedLines: 600,
        reply: "Profiles are a feature of their own.",
        session: { action: "queue-plan", chunkId: null, note: null },
        bigRequest: { title: "Profile pages", suggested: "next-plan", place },
      });
      const HLD_ADDITION = {
        summary: "Everyone gets a page.",
        changes: [],
        requirements: ["A visitor can open a profile."],
        decisions: [],
      };
      const LLD_ADDITION = {
        design: { overview: "One module.", fileStructure: "src/c.mjs", diagrams: [], dataSchemas: "None." },
        chunks: [{ ...outlined("001", "c", []), title: "Show a profile" }],
        before: null,
      };
      const message = { message: "add profile pages", mode: "code" as const };

      /** A project with chunk 001 on show, whose next chunk's code is asked for: the scripted replies go in order. */
      const onShow = async (replies: Partial<Record<Role, unknown[]>>) => {
        const session = await planApproved({ ...replies, held: 99, isFirstShown: true });
        await vi.waitFor(() => expect(session.requests.get("chunker")).toHaveLength(1), 10_000);
        return session;
      };

      const waitFor = (handlers: SessionHandlers, state: string) =>
        vi.waitFor(async () => {
          const { harness } = await handlers["session.getView"]({});
          expect(harness?.bigRequests).toMatchObject([{ state }]);
        }, 10_000);

      it("saves it, asks where it goes, and adds only what the user approved to the plan", async () => {
        const { handlers, sent } = await onShow({
          planner: [asks(), HLD_ADDITION],
          chunker: [fileReply("src/b.mjs", B), LLD_ADDITION],
          explainer: [explanation("src/b.mjs", 2, false)],
        });
        const asked = await handlers["session.chat"](message);
        expect(asked.notices[0]).toContain("so you don't have to ask again");
        expect(asked.view.harness).toMatchObject({
          phase: "AWAIT_DECISION",
          chunkId: "001",
          bigRequests: [{ id: "big-1", title: "Profile pages", request: "add profile pages", state: "undecided" }],
        });

        await handlers["session.changeRequest"]({ id: "big-1", change: { type: "place", place: "this-plan" } });
        await waitFor(handlers, "review");
        // The window is told once the draft is saved, so a moment after the view has it.
        await vi.waitFor(() => expect(sent.map(({ name }) => name)).toContain("session.updated"), 10_000);
        const review = (await handlers["session.getView"]({})).harness;
        expect(review?.plan.chunks).toHaveLength(2);
        expect(review?.bigRequests[0]?.addition).toMatchObject({ chunks: [{ title: "Show a profile" }], before: null });

        const added = await handlers["session.changeRequest"]({ id: "big-1", change: { type: "approve" } });

        expect(added.view.harness).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001", bigRequests: [] });
        expect(added.view.harness?.plan.chunks.map((c) => c.title)).toEqual([
          "Add src/a.mjs",
          "Add src/b.mjs",
          "Show a profile",
        ]);
        expect(added.view.harness?.spec).toContain("## Added: Profile pages");
      });

      it("keeps the finished plan open until the user starts the next one", async () => {
        const { handlers } = await onShow({
          planner: [asks("next-plan"), NO_QUESTIONS, SPEC_DRAFT],
          chunker: [fileReply("src/b.mjs", B)],
          explainer: [explanation("src/b.mjs", 2, false)],
        });
        const asked = await handlers["session.chat"](message);
        expect(asked.view.harness?.bigRequests).toMatchObject([{ state: "next-plan" }]);
        await expect(handlers["session.startNextPlan"]({ id: "big-1" })).rejects.toThrow("Finish the current task");

        await handlers["session.approve"]({});
        const done = await handlers["session.approve"]({});
        expect(done.view.harness).toMatchObject({ phase: "DONE", bigRequests: [{ id: "big-1" }] });
        expect(done.view.harness?.plan.chunks).toHaveLength(2);

        const started = await handlers["session.startNextPlan"]({ id: "big-1" });

        expect(started.view.harness).toMatchObject({ phase: "SPEC_REVIEW", bigRequests: [], plan: { chunks: [] } });
        expect(started.view.harness?.request).toContain("add profile pages");
      });

      it("keeps the next plan saved when its HLD can't be written", async () => {
        const { handlers } = await onShow({
          planner: [asks("next-plan"), API_DOWN],
          chunker: [fileReply("src/b.mjs", B)],
          explainer: [explanation("src/b.mjs", 2, false)],
        });
        await handlers["session.chat"](message);
        await handlers["session.approve"]({});
        await handlers["session.approve"]({});

        await expect(handlers["session.startNextPlan"]({ id: "big-1" })).rejects.toThrow();

        const { harness } = await handlers["session.getView"]({});
        expect(harness).toMatchObject({ phase: "SPEC", bigRequests: [{ id: "big-1", state: "next-plan" }] });
      });

      it("writes the first new chunk at once when the rest of the plan is built already", async () => {
        const { handlers } = await onShow({
          planner: [asks("this-plan"), HLD_ADDITION],
          chunker: [fileReply("src/b.mjs", B), LLD_ADDITION, fileReply("src/c.mjs", "export const c = 3;\n")],
          explainer: [explanation("src/b.mjs", 2, false), explanation("src/c.mjs", 1, false)],
        });
        await handlers["session.approve"]({});
        expect((await handlers["session.chat"](message)).view.harness?.chunkId).toBe("002");
        await waitFor(handlers, "review");
        const done = await handlers["session.approve"]({});
        expect(done.view.harness?.phase).toBe("DONE");
        expect(done.notices).toContainEqual(expect.stringContaining("**Profile pages** can still join this plan"));

        const added = await handlers["session.changeRequest"]({ id: "big-1", change: { type: "approve" } });

        expect(added.view.harness?.presented).toMatchObject({ position: 3, total: 3, chunk: { id: "003" } });
        expect(added.view.harness?.plan.chunks.map((c) => c.status)).toEqual(["approved", "approved", "presented"]);
      });
    });

    it("waits for that chunk and shows it, without writing it again", async () => {
      const { root, handlers, requests } = await reviewing({
        chunker: [fileReply("src/b.mjs", B)],
        explainer: [explanation("src/b.mjs", 2, false)],
      });

      const approved = await handlers["session.approve"]({});

      expect(approved.view.harness?.presented?.chunk.id).toBe("002");
      expect(await readFile(join(root, "src", "b.mjs"), "utf8")).toBe(B);
      expect(requests.get("chunker")).toHaveLength(1);
      expect(requests.get("explainer")).toHaveLength(1);
    });

    it("says nothing of that chunk while the user reviews, then shows its thinking and steps from the start", async () => {
      const { handlers, sent } = await reviewing({
        chunker: [fileReply("src/b.mjs", B)],
        explainer: [explanation("src/b.mjs", 2, false)],
      });
      expect(sent).toEqual([]);

      const approved = await handlers["session.approve"]({});

      const deltas = sent.filter(({ name }) => name === "session.reasoning").map(({ params }) => params);
      expect(deltas).toEqual([{ delta: "b needs a. " }, { delta: "Now I'm sure." }]);
      const turn = approved.view.harness?.chat.at(-1);
      expect(turn?.reasoning).toBe("b needs a. Now I'm sure.");
      const steps = turn?.steps.map(({ text }) => text) ?? [];
      const pickedUp = steps.findIndex((text) => text.startsWith("I started writing **Add src/b.mjs**"));
      expect(pickedUp).toBeGreaterThan(-1);
      expect(steps.slice(pickedUp)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^Chunker .* answered in/),
          expect.stringMatching(/^Explainer .* answered in/),
        ]),
      );
    });

    it("keeps a chunk started by the last step out of the chat too", async () => {
      const { handlers, sent, writing } = await planApproved({
        chunker: [fileReply("src/a.mjs", A), fileReply("src/b.mjs", B)],
        explainer: [explanation("src/a.mjs", 1, true), explanation("src/b.mjs", 2, false)],
        held: 2,
      });

      const shown = await handlers["session.next"]({});
      const count = sent.length;
      await writing;

      expect(shown.view.harness?.presented?.chunk.id).toBe("001");
      expect(sent.slice(count)).toEqual([]);
      expect(JSON.stringify(sent)).not.toContain("b needs a.");
    });

    it("says so when that chunk can't be finished, and writes it again", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { handlers } = await reviewing({
        chunker: [API_DOWN, fileReply("src/b.mjs", B)],
        explainer: [explanation("src/b.mjs", 2, false)],
      });

      const approved = await handlers["session.approve"]({});

      expect(approved.view.harness?.presented?.chunk.id).toBe("002");
      const notes = approved.view.harness?.chat.at(-1)?.steps.filter(({ kind }) => kind === "note");
      expect(notes?.map(({ text }) => text)).toContainEqual(
        expect.stringMatching(
          /^I couldn't finish the chunk I had started, so I'm writing it again\..*the API is down/s,
        ),
      );
    });

    it("doesn't wait for that chunk when the user's edits mean it no longer fits", async () => {
      const { root, handlers } = await reviewing({
        reconciler: [
          {
            items: [
              { hunks: ["h1"], category: "style", summary: "A comment.", confidence: 0.9, convention: "Comment." },
            ],
          },
        ],
        chunker: [fileReply("src/b.mjs", B)],
        explainer: [explanation("src/b.mjs", 2, false)],
      });
      await writeFile(join(root, "src", "a.mjs"), `// The first constant.\n${A}`);

      // The held writer is never released, so this only ends because nothing waits for it.
      const approved = await handlers["session.approve"]({});

      expect(approved.view.harness?.presented?.chunk.id).toBe("002");
    });
  });

  it("asks the planner's clarifying questions and waits for the answers", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const answered: Promise<unknown>[] = [];
    const { handlers, sent } = start(
      root,
      {
        planner: [
          { questions: [{ question: "Which language?", suggestions: ["JavaScript", "TypeScript"] }] },
          SPEC_DRAFT,
        ],
      },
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
      params: { questionId: "q1", question: "Which language?", suggestions: ["JavaScript", "TypeScript"] },
    });
    expect(await readFile(join(projectStateDir(root), "spec.md"), "utf8")).toContain("Two constants");
    const turn = (await new HarnessStore(root).readChat()).turns.at(-1);
    // What the planner is doing comes as notes in the turn: the answers confirmed, then what the HLD decided.
    expect(turn?.steps.filter((step) => step.kind === "note").map((step) => step.text)).toEqual([
      expect.stringMatching(/^Got it, going with:\n- JavaScript\n\nWriting the HLD now/),
      expect.stringMatching(/^The HLD is ready: \*\*Two constants\*\*/),
    ]);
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

    expect(result.notices).toEqual([
      "Rejected **Add src/a.mjs** and took it out of your files.",
      "**Add a as a function** (1 of 2) is in your files. Review it in the Changes tab, then approve it, reject it or go back.",
    ]);
    expect(result.view.harness).toMatchObject({
      phase: "AWAIT_DECISION",
      presented: { chunk: { source: "alternative" }, files: [{ file: "src/a.mjs", content: A_FUNCTION }] },
    });
    expect(result.view.harness?.plan.chunks[0]?.attempts).toEqual([expect.objectContaining({ reason: "too plain" })]);
  });

  it("keeps a decision and reports the failure when the step after it fails", async () => {
    const root = await repo();
    // Nobody can explain chunk 002, so presenting it fails after chunk 001 is approved.
    const { handlers } = await presentFirstChunk(root, { explainer: [API_DOWN] });

    const result = await handlers["session.approve"]({});

    expect(result.notices[0]).toBe("Approved **Add src/a.mjs**.");
    expect(result.notices.at(-1)).toBe("Your approval is saved. Type “next” in the chat to try again.");
    expect(result.view.harness?.plan.chunks[0]?.status).toBe("approved");
  });

  it("keeps the HLD's approval when the LLD can't be written, and writes the LLD on request", async () => {
    const root = await repo();
    const { handlers, ready } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, API_DOWN, ANSWER_KEY],
      chunker: [PLAN],
    });
    await handlers["session.init"]({ mode: "pro" });
    await handlers["session.writeSpec"]({ request: "export two constants" });

    const failed = await handlers["session.approve"]({});

    expect(failed.notices[0]).toBe("Approved the HLD.");
    expect(failed.notices.at(-1)).toBe("Your approval is saved. Press Write the LLD to try again.");
    expect(failed.view.harness?.phase).toBe("ANSWER_KEY");
    expect(ready).toEqual([{ kind: "hld", title: "Two constants" }]);

    const plan = await handlers["session.plan"]({});
    expect(plan.view.harness?.phase).toBe("PLAN_REVIEW");
  });

  it("goes on from what the step after a decision had finished when its model couldn't be reached", async () => {
    const root = await repo();
    const { handlers } = await presentFirstChunk(root, {
      explainer: ["no explanation", API_DOWN, explanation("src/b.mjs", 2, false)],
    });

    const failed = await handlers["session.approve"]({});
    expect(failed.view.harness).toMatchObject({ phase: "GENERATE_CHUNK", resume: { savedSteps: 1 } });

    const { view } = await handlers["session.next"]({});
    expect(view.harness).toMatchObject({ phase: "AWAIT_DECISION", resume: null });
  });

  it("gates a chunk on its quiz, keeping the open round's answers out of the view until it is graded", async () => {
    const root = await repo();
    // Leave the choices in the order written, so "B" stays wrong in the first round and right in the second.
    vi.spyOn(Math, "random").mockReturnValue(0.999_999);
    const question = {
      kind: "multiple-choice",
      prompt: "What is a?",
      concept: "constants",
      code: null,
      choices: [
        { text: "1", why: "a is 1." },
        { text: "2", why: "That is b." },
      ],
      correct: 0,
      explanation: "a is 1.",
    };
    const retry = { ...question, prompt: "What does a hold?", choices: [...question.choices].reverse(), correct: 1 };
    const { handlers, presented, sent, ready } = await presentFirstChunk(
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
        questions: [
          { kind: "multiple-choice", prompt: "What is a?", concept: "constants", code: null, choices: ["1", "2"] },
        ],
      },
    ]);
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Writing the quiz..." });
    expect(ready.at(-1)).toEqual({ kind: "quiz", chunkTitle: "Add src/a.mjs" });
    const announced = ready.length;
    await handlers["session.startQuiz"]({});
    expect(ready).toHaveLength(announced);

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
      prerequisites: ["Open a terminal in the project folder"],
      tests: [
        {
          title: "a is 1",
          steps: ["Run: node show-a.mjs larkcode-test-data/input.txt"],
          expected: "1",
        },
      ],
      testData: [{ path: "input.txt", content: "a\n" }],
    };
    const { handlers, sent, ready } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, ANSWER_KEY],
      chunker: [PLAN],
      explainer: [explanation("src/a.mjs", 1, true), tests, explanation("src/b.mjs", 2, false)],
    });
    await handlers["session.init"]({ mode: "pro" });
    const configPath = join(projectStateDir(root), "config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    await writeFile(configPath, JSON.stringify({ ...config, manualTests: { mode: "gated" } }));
    await handlers["session.writeSpec"]({ request: "export two constants" });
    await handlers["session.approve"]({});
    const presented = await handlers["session.approve"]({});
    expect(presented.view.harness).toMatchObject({
      phase: "VERIFY",
      manualTests: { mode: "gated", note: null, prerequisites: [], tests: [], isWritten: false, testData: [] },
    });
    await expect(handlers["session.approve"]({})).rejects.toThrow(/manual tests to check off/);

    const started = await handlers["session.startManualTests"]({});
    expect(started.notices).toEqual(["Try each test in the Manual tests panel and check it off when it works."]);
    expect(started.view.harness?.manualTests).toMatchObject({
      isWritten: true,
      prerequisites: ["Open a terminal in the project folder"],
      tests: [{ title: "a is 1", checked: false }],
      testData: [join(projectStateDir(root), "test-data", "input.txt")],
    });
    expect(sent.map((s) => s.params)).toContainEqual({ message: "Writing manual tests..." });
    expect(ready.at(-1)).toEqual({ kind: "manual-tests", chunkTitle: "Add src/a.mjs", count: 1 });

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

  it("saves the settings while a step runs, and the step carries on", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const explainer = { provider: "anthropic", model: "claude-sonnet-5-6" } as const;
    const saveThenAnswer = async (questionId: string) => {
      const base = (await handlersRef?.["session.getView"]({}))?.harness?.settings;
      if (!base) throw new Error("expected settings");
      const settings = { ...base, models: { ...base.models, explainer } };
      const saved = await handlersRef?.["session.saveSettings"]({ settings, base });
      await handlersRef?.["session.answerQuestion"]({ questionId, answer: "JavaScript" });
      return saved;
    };
    let saving: ReturnType<typeof saveThenAnswer> | undefined;
    const { handlers } = start(
      root,
      { planner: [{ questions: [{ question: "Which language?", suggestions: [] }] }, SPEC_DRAFT] },
      (notification) => {
        if (notification.name === "session.question") saving = saveThenAnswer(notification.params.questionId);
      },
    );
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });

    const written = await handlers["session.writeSpec"]({ request: "export two constants" });

    expect((await saving)?.notices).toEqual([
      "Saved the project's settings. Explainer model: not set → anthropic claude-sonnet-5-6.",
    ]);
    expect(written.view.harness?.phase).toBe("SPEC_REVIEW");
    expect(written.view.harness?.settings.models.explainer).toEqual(explainer);
  });

  it("cancels the action in progress", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const { handlers } = start(
      root,
      { planner: [{ questions: [{ question: "Which language?", suggestions: [] }] }] },
      (notification) => {
        if (notification.name === "session.question") void handlersRef?.["session.cancel"]({});
      },
    );
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });

    await expect(handlers["session.writeSpec"]({ request: "export two constants" })).rejects.toThrow("Cancelled.");
    expect((await handlers["session.getView"]({})).harness?.phase).toBe("SPEC");
  });

  it("saves what an interrupted step finished, offers to resume it, and reuses it when the step runs again", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    let busyDuringCall: string | undefined;
    const questions: string[] = [];
    let calls = 0;
    const reply = (value: unknown) => ({ text: JSON.stringify(value), usage: {}, finishReason: "stop", warnings: [] });
    const planner: ModelProvider = {
      ...scriptedProvider([]).provider,
      generateText: async () => {
        calls += 1;
        if (calls === 1) return reply({ questions: [{ question: "Which language?", suggestions: [] }] }) as never;
        if (calls === 2) {
          // The app is closed while the spec is being written.
          busyDuringCall = service.busyWith();
          void service.stop();
          throw new Error("stopped");
        }
        return reply(SPEC_DRAFT) as never;
      },
    };
    const service = createSessionService({
      projectRoot: root,
      env: async () => process.env,
      providerFor: () => planner,
      trustFile: join(root, "..", "trusted-endpoints.json"),
      notify: (name, params) => {
        if (name !== "session.question") return;
        const { questionId, question } = params as NotificationParams<"session.question">;
        questions.push(question);
        void handlersRef?.["session.answerQuestion"]({ questionId, answer: "JavaScript" });
      },
    });
    services.push(service);
    const { handlers } = service;
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });

    await expect(handlers["session.writeSpec"]({ request: "export two constants" })).rejects.toThrow("Cancelled.");
    expect(busyDuringCall).toBe("Your message: export two constants");
    expect(service.busyWith()).toBeUndefined();
    const interrupted = await handlers["session.getView"]({});
    expect(interrupted.harness?.phase).toBe("SPEC");
    expect(interrupted.harness?.resume).toMatchObject({
      trigger: { type: "message", text: "export two constants", mode: "plan" },
      savedSteps: 2,
    });

    const resumed = await handlers["session.writeSpec"]({ request: "export two constants" });

    // The questions and the answer came from what was saved: only the spec went to the model, and nobody was asked.
    expect(calls).toBe(3);
    expect(questions).toEqual(["Which language?"]);
    expect(resumed.view.harness?.phase).toBe("SPEC_REVIEW");
    expect(resumed.view.harness?.resume).toBeNull();
    const turn = resumed.view.harness?.chat.at(-1);
    expect(turn?.steps).toContainEqual({ kind: "answer", text: "JavaScript" });
  });

  it("throws away saved work on request", async () => {
    const root = await repo();
    let handlersRef: SessionService["handlers"] | undefined;
    const { handlers } = start(
      root,
      { planner: [{ questions: [{ question: "Which language?", suggestions: [] }] }] },
      (notification) => {
        if (notification.name === "session.question") void handlersRef?.["session.cancel"]({});
      },
    );
    handlersRef = handlers;
    await handlers["session.init"]({ mode: "learn" });
    await expect(handlers["session.writeSpec"]({ request: "export two constants" })).rejects.toThrow("Cancelled.");
    expect((await handlers["session.getView"]({})).harness?.resume?.savedSteps).toBe(1);

    const discarded = await handlers["session.discardResume"]({});

    expect(discarded.notices).toEqual(["Discarded the saved work. Running the step again starts from scratch."]);
    expect(discarded.view.harness?.resume).toBeNull();
  });

  it("announces a revised HLD and a revised LLD", async () => {
    const root = await repo();
    const { handlers, ready, onStart } = start(root, {
      planner: [NO_QUESTIONS, SPEC_DRAFT, { ...SPEC_DRAFT, title: "Two numbers" }, ANSWER_KEY, ANSWER_KEY],
      chunker: [PLAN, PLAN],
    });
    await handlers["session.init"]({ mode: "pro" });
    onStart.mockClear();
    await handlers["session.writeSpec"]({ request: "export two constants" });
    expect(onStart).toHaveBeenCalledOnce();

    await handlers["session.writeSpec"]({ feedback: "call them numbers" });
    await handlers["session.approve"]({});
    await handlers["session.plan"]({ feedback: "say more about each chunk" });

    expect(ready).toEqual([
      { kind: "hld", title: "Two constants" },
      { kind: "hld", title: "Two numbers" },
      { kind: "lld", chunkCount: 2 },
      { kind: "lld", chunkCount: 2 },
    ]);
  });

  it("announces proposed changes to the LLD after an edit that changes direction", async () => {
    const root = await repo();
    const renamed = 'import { one } from "./a.mjs";\nexport const b = one + 1;\n';
    const { handlers, ready } = await presentFirstChunk(root, {
      reconciler: [
        {
          items: [
            {
              hunks: ["h1"],
              category: "direction-change",
              summary: "Renames a to one.",
              confidence: 0.9,
              specChange: "The constant in a.mjs is called one.",
            },
          ],
        },
      ],
      chunker: [
        {
          chunks: [
            {
              kind: "new",
              ...planned("002", "src/b.mjs", ["001"]),
              replaces: ["002"],
              contents: [{ path: "src/b.mjs", content: renamed }],
              reason: "Uses the renamed constant.",
            },
          ],
          removed: [],
        },
      ],
    });
    await writeFile(join(root, "src", "a.mjs"), "export const one = 1;\n");

    const approved = await handlers["session.approve"]({});

    expect(approved.view.harness?.phase).toBe("REPLAN_REVIEW");
    expect(ready.at(-1)).toEqual({ kind: "lld-changes" });
  });

  it("opens a project with a broken chat to the recovery screen, and repairs it even though the chat holds the mode", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    await handlers["session.init"]({ mode: "learn" });
    await writeFile(join(projectStateDir(root), "chat.json"), '{"turns": [');

    const broken = await handlers["session.getView"]({});

    expect(broken.harness).toBeNull();
    expect(broken.recovery).toEqual({
      problems: [{ file: "chat.json", message: expect.any(String), repair: "remove" }],
      restorePoint: null,
    });
    const repaired = await handlers["session.recover"]({ method: "repair" });
    expect(repaired.notices[0]).toBe("Repaired chat.json.");
    expect(repaired.view.recovery).toBeUndefined();
    expect(repaired.view.harness?.phase).toBe("SPEC");
  });

  it("offers the newest sound checkpoint when a file the session needs is broken, and restores it", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    await handlers["session.init"]({ mode: "learn" });
    await writeFile(join(projectStateDir(root), "cursor.json"), "");

    const broken = await handlers["session.getView"]({});

    expect(broken.recovery?.problems).toEqual([
      { file: "cursor.json", message: expect.any(String), repair: "restore" },
    ]);
    expect(broken.recovery?.restorePoint).toEqual({ label: "init", date: expect.any(String) });
    const restored = await handlers["session.recover"]({ method: "restore" });
    expect(restored.notices[0]).toMatch(/^Restored LarkCode's files from the checkpoint init \(/);
    expect(restored.view.harness?.phase).toBe("SPEC");
  });

  it("starts fresh: the project opens as one LarkCode hasn't set up", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    await handlers["session.init"]({ mode: "learn" });
    await writeFile(join(projectStateDir(root), "config.json"), "{");

    const reset = await handlers["session.recover"]({ method: "reset" });

    expect(reset.view).toEqual({ projectRoot: root, projectName: expect.any(String), harness: null });
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("# demo\n");
  });

  it("refuses an answer to a question that isn't waiting", async () => {
    const root = await repo();
    const { handlers } = start(root, {});

    await expect(handlers["session.answerQuestion"]({ questionId: "q9", answer: "yes" })).rejects.toThrow(
      "That question is no longer waiting for an answer.",
    );
  });

  it("passes core's errors through for the user, in the app's words rather than CLI commands", async () => {
    const root = await repo();
    const { handlers } = start(root, {});
    await handlers["session.init"]({ mode: "learn" });

    const error = await handlers["session.approve"]({}).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Can't approve anything now: no task is under way, so there is no High Level Design (HLD) yet. Describe what to build in the chat.",
    );
    const { harness } = await handlers["session.getView"]({});
    expect(harness?.chat.at(-1)?.reply.join(" ")).not.toMatch(/larkcode [a-z]/);
  });

  describe("chat", () => {
    const triage = (
      route: "answer" | "quick" | "unsure" | "plan" | "feedback" | "session",
      estimatedLines: number,
      reply: string,
      session: { action: string; chunkId: string | null; note: string | null } | null = null,
    ) => ({
      assessment: `Assessment: ${route} in ${estimatedLines} lines.`,
      route,
      estimatedLines,
      reply,
      session,
    });

    /** The planner's read of a small change, and the chunker's code for it. */
    const SMALL_CHANGE = {
      title: "Two constants",
      brief: "Export `a` and `b`.",
      files: ["src/a.mjs"],
      verify: "node src/a.mjs",
      checks: null,
    };
    const BOTH_FILES = {
      files: [
        { path: "src/a.mjs", content: "export const a = 1;\n" },
        { path: "README.md", content: "# Two constants\n" },
      ],
    };

    const EXPLAINS_BOTH = {
      ...explanation("src/a.mjs", 1, false),
      fileSummaries: [
        { file: "src/a.mjs", summary: "Holds a.", before: null },
        { file: "README.md", summary: "Describes the project.", before: "Names the project." },
      ],
    };

    it("does a small request in one chunk: one planner call, no design or plan, and any file it needs", async () => {
      const root = await repo();
      const { handlers, sent, requests } = start(root, {
        planner: [{ ...triage("quick", 10, "I'll add `a` and update the README."), change: SMALL_CHANGE }],
        chunker: [BOTH_FILES],
        explainer: [EXPLAINS_BOTH],
      });
      await handlers["session.init"]({ mode: "pro" });

      const result = await handlers["session.chat"]({ message: "export a and fix the readme", mode: "code" });

      expect(result.view.harness).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
      // The chunk lists the files it really changed, not the planner's guess.
      expect(result.view.harness?.plan.chunks).toMatchObject([
        { title: "Two constants", files: ["README.md", "src/a.mjs"], wholeRequest: true, status: "presented" },
      ]);
      expect(requests.get("planner")).toHaveLength(1);
      expect(requests.get("chunker")).toHaveLength(1);
      expect(requests.get("chunker")?.[0]?.messages[0]?.content).toContain("the whole of a small change");
      const [turn] = result.view.harness?.chat ?? [];
      expect(turn).toMatchObject({
        id: "t1",
        trigger: { type: "message", text: "export a and fix the readme", mode: "code" },
        route: "quick",
        reasoning: "Assessment: quick in 10 lines.",
        outcome: "done",
      });
      expect(turn?.steps).toContainEqual({ kind: "step", text: "Doing it in one chunk: Two constants" });
      expect(sent).toContainEqual({ name: "session.reasoning", params: { delta: "Assessment: quick in 10 lines." } });
    });

    it("does a small change again in one chunk, never with an LLD, when the user wants it different", async () => {
      const root = await repo();
      const move = { action: "restart-plan", chunkId: null, note: "Name the constant b instead." };
      const { handlers, requests } = start(root, {
        planner: [
          { ...triage("quick", 10, "I'll add `a`."), change: SMALL_CHANGE },
          triage("session", 0, "Doing it again.", move),
        ],
        chunker: [BOTH_FILES, BOTH_FILES],
        explainer: [EXPLAINS_BOTH, EXPLAINS_BOTH],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.chat"]({ message: "export a", mode: "code" });

      const { view, notices } = await handlers["session.chat"]({ message: "should be called b", mode: "code" });

      expect(view.harness).toMatchObject({
        phase: "AWAIT_DECISION",
        request: "export a\n\nName the constant b instead.\n",
        plan: { chunks: [{ title: "Two constants", wholeRequest: true, status: "presented" }] },
      });
      expect(notices[0]).toBe("Took 1 chunk out of your files.");
      expect(notices.join(" ")).not.toContain("LLD");
      const [, again, ...more] = requests.get("chunker") ?? [];
      expect(more).toEqual([]);
      expect(again?.messages[0]?.content).toContain("Export `a` and `b`.");
      expect(again?.messages[0]?.content).toContain("this wins:\nName the constant b instead.");
    });

    it("starts over with a small new request in one chunk, and with a design when nobody sized it", async () => {
      const root = await repo();
      await presentFirstChunk(root, {});
      const move = { action: "start-fresh", chunkId: null, note: "export a and fix the readme" };
      const chat = start(root, {
        planner: [{ ...triage("session", 10, "Starting over with that.", move), change: SMALL_CHANGE }],
        chunker: [BOTH_FILES],
        explainer: [EXPLAINS_BOTH],
      });

      const { view } = await chat.handlers["session.chat"]({ message: "scrap it, just export a", mode: "code" });

      expect(view.harness).toMatchObject({
        phase: "AWAIT_DECISION",
        request: "export a and fix the readme\n",
        plan: { chunks: [{ title: "Two constants", wholeRequest: true }] },
      });

      const unsized = start(root, {
        planner: [triage("session", 0, "Starting over.", move), NO_QUESTIONS, SPEC_DRAFT],
      });
      const planned = await unsized.handlers["session.chat"]({ message: "scrap it for a new app", mode: "code" });
      expect(planned.view.harness?.phase).toBe("SPEC_REVIEW");
    });

    it("asks one chunk or split when the size is unclear, and does the choice from the planner's first read", async () => {
      const root = await repo();
      const { handlers, requests } = start(root, {
        planner: [{ ...triage("unsure", 180, "It depends how many pages use it."), change: SMALL_CHANGE }],
        chunker: [BOTH_FILES],
        explainer: [EXPLAINS_BOTH],
      });
      await handlers["session.init"]({ mode: "pro" });

      const asked = await handlers["session.chat"]({ message: "tidy the site", mode: "code" });
      expect(asked.view.harness?.phase).toBe("SPEC");
      expect(asked.view.harness?.chat[0]).toMatchObject({
        route: "offer",
        offer: { request: "tidy the site", status: "open", size: "unsure", change: SMALL_CHANGE },
        reply: ["It depends how many pages use it.", expect.stringContaining("split into chunks by feature")],
      });

      const done = await handlers["session.takeOffer"]({ turnId: "t1", choice: "one-chunk" });
      expect(done.view.harness).toMatchObject({ phase: "AWAIT_DECISION", plan: { chunks: [{ wholeRequest: true }] } });
      expect(done.view.harness?.chat[0]?.offer?.status).toBe("one-chunk");
      expect(requests.get("planner")).toHaveLength(1);
    });

    it("does the waiting request in one chunk when the user says so in the chat", async () => {
      const root = await repo();
      const move = { action: "one-chunk", chunkId: null, note: null };
      const { handlers } = start(root, {
        planner: [
          { ...triage("unsure", 180, "Hard to say."), change: SMALL_CHANGE },
          triage("session", 0, "Doing it in one chunk.", move),
        ],
        chunker: [BOTH_FILES],
        explainer: [EXPLAINS_BOTH],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.chat"]({ message: "tidy the site", mode: "code" });

      const done = await handlers["session.chat"]({ message: "just one chunk please", mode: "code" });

      expect(done.view.harness).toMatchObject({
        phase: "AWAIT_DECISION",
        request: "tidy the site\n",
        plan: { chunks: [{ title: "Two constants", wholeRequest: true }] },
      });
    });

    it("splits a request into chunks by feature when the user picks that", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [triage("unsure", 180, "Hard to say."), SPEC_DRAFT, ANSWER_KEY],
        chunker: [PLAN],
        explainer: [explanation("src/a.mjs", 1, true)],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.chat"]({ message: "export two constants", mode: "code" });

      const result = await handlers["session.takeOffer"]({ turnId: "t1", choice: "split" });

      expect(result.view.harness).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
      expect(result.view.harness?.chat[1]).toMatchObject({
        trigger: { type: "action", label: "Split into chunks by feature" },
        reply: [
          "Planned **Two constants** in 2 chunks.",
          "**Add src/a.mjs** (1 of 2) is in your files. Review it in the Changes tab, then approve it, reject it or go back.",
        ],
      });
    });

    it("offers a full plan for a big request in code mode, and drafts the spec when the offer is taken", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [triage("plan", 450, "This touches the whole app."), NO_QUESTIONS, SPEC_DRAFT],
      });
      await handlers["session.init"]({ mode: "pro" });

      const offered = await handlers["session.chat"]({ message: "build a blog engine", mode: "code" });
      expect(offered.view.harness?.phase).toBe("SPEC");
      expect(offered.view.harness?.chat[0]).toMatchObject({
        route: "offer",
        offer: { request: "build a blog engine", status: "open" },
        reply: ["This touches the whole app.", expect.stringContaining("Want me to draft a full plan?")],
      });

      const taken = await handlers["session.takeOffer"]({ turnId: "t1", choice: "plan" });
      expect(taken.view.harness).toMatchObject({ phase: "SPEC_REVIEW", request: "build a blog engine\n" });
      expect(taken.view.harness?.chat.map((t) => t.offer?.status)).toEqual(["plan", undefined]);
      expect(taken.view.harness?.chat[1]).toMatchObject({
        trigger: { type: "action", label: "Draft a full plan" },
        route: "plan",
      });
      // A task is under way now, so the offer can't start another.
      await expect(handlers["session.takeOffer"]({ turnId: "t1", choice: "split" })).rejects.toThrow(
        "Finish the current task first",
      );
    });

    it("sends attached images to the planner and saves attached text files in the request", async () => {
      const root = await repo();
      const { handlers, requests } = start(root, {
        planner: [triage("quick", 50, "Small."), NO_QUESTIONS, SPEC_DRAFT],
      });
      await handlers["session.init"]({ mode: "pro" });

      const result = await handlers["session.chat"]({
        message: "build what the sketch shows",
        mode: "plan",
        attachments: [
          { name: "sketch.png", data: PNG },
          { name: "notes.txt", data: Buffer.from("two constants\n").toString("base64") },
        ],
      });

      const image = { mediaType: "image/png", data: PNG };
      expect(requests.get("planner")?.map((r) => r.messages[0]?.images)).toEqual([[image], [image], [image]]);
      expect(result.view.harness?.request).toContain(
        "build what the sketch shows\n\nThe user attached an image: `sketch.png` (stand-in `larkcode-file:sketch.png`).",
      );
      expect(result.view.harness?.request).toContain(
        "The user attached the file `notes.txt` (stand-in `larkcode-file:notes.txt`):\n```\ntwo constants\n```",
      );
      const trigger = result.view.harness?.chat[0]?.trigger;
      expect(trigger).toMatchObject({
        type: "message",
        text: "build what the sketch shows",
        attachments: [
          { kind: "image", name: "sketch.png", mediaType: "image/png" },
          { kind: "text", name: "notes.txt", bytes: 14 },
        ],
      });
      const sketch = trigger?.type === "message" ? trigger.attachments?.[0] : undefined;
      if (!sketch) throw new Error("expected the saved sketch");
      expect(await handlers["session.readAttachment"]({ attachment: sketch })).toEqual(image);
    });

    it("keeps a big request's attachments for when its plan offer is taken", async () => {
      const root = await repo();
      const { handlers, requests } = start(root, {
        planner: [triage("plan", 450, "This touches the whole app."), NO_QUESTIONS, SPEC_DRAFT],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.chat"]({
        message: "build this dashboard",
        mode: "code",
        attachments: [{ name: "mockup.png", data: PNG }],
      });

      await handlers["session.takeOffer"]({ turnId: "t1", choice: "plan" });

      const image = { mediaType: "image/png", data: PNG };
      expect(requests.get("planner")?.map((r) => r.messages[0]?.images)).toEqual([[image], [image], [image]]);
    });

    it("refuses a file it can't attach before the message starts anything", async () => {
      const root = await repo();
      const { handlers } = start(root, { planner: [triage("answer", 0, "Unused.")] });
      await handlers["session.init"]({ mode: "pro" });
      const binary = Buffer.from([0x00, 0xff, 0x10]).toString("base64");

      await expect(
        handlers["session.chat"]({
          message: "read this",
          mode: "code",
          attachments: [{ name: "app.bin", data: binary }],
        }),
      ).rejects.toThrow("Can't attach `app.bin`");
      expect((await handlers["session.getView"]({})).harness?.chat).toEqual([]);
    });

    it("answers a question without changing the session", async () => {
      const root = await repo();
      const { handlers } = start(root, { planner: [triage("answer", 0, "It only has a README.")] });
      await handlers["session.init"]({ mode: "pro" });

      const result = await handlers["session.chat"]({ message: "what is in this project?", mode: "code" });

      expect(result.view.harness?.phase).toBe("SPEC");
      expect(result.view.harness?.chat[0]).toMatchObject({ route: "answer", reply: ["It only has a README."] });
    });

    it("writes a full spec, with the planner's questions, for any change in plan mode", async () => {
      const root = await repo();
      let handlersRef: SessionService["handlers"] | undefined;
      const { handlers } = start(
        root,
        {
          planner: [
            triage("quick", 50, "Small, but you asked for a plan."),
            { questions: [{ question: "Which names?", suggestions: ["a and b", "x and y"] }] },
            SPEC_DRAFT,
          ],
        },
        (sent) => {
          if (sent.name === "session.question") {
            void handlersRef?.["session.answerQuestion"]({ questionId: sent.params.questionId, answer: "1" });
          }
        },
      );
      handlersRef = handlers;
      await handlers["session.init"]({ mode: "pro" });

      const result = await handlers["session.chat"]({ message: "export two constants", mode: "plan" });

      expect(result.view.harness?.phase).toBe("SPEC_REVIEW");
      expect(result.view.harness?.chat[0]).toMatchObject({ route: "plan" });
      expect(result.view.harness?.chat[0]?.steps).toEqual(
        expect.arrayContaining([
          { kind: "question", text: "Which names?" },
          // The choice number is recorded as the suggestion it picks.
          { kind: "answer", text: "a and b" },
        ]),
      );
    });

    it("takes a message as feedback while the spec is under review", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [
          NO_QUESTIONS,
          SPEC_DRAFT,
          triage("quick", 50, "I'll add a third constant to the spec."),
          { ...SPEC_DRAFT, title: "Three constants" },
        ],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.writeSpec"]({ request: "export two constants" });

      const result = await handlers["session.chat"]({ message: "add a third", mode: "code" });

      expect(result.notices).toEqual(["Revised the HLD: **Three constants**. Approve it when it looks right."]);
      expect(result.view.harness?.chat.at(-1)).toMatchObject({
        route: "feedback",
        reply: [
          "I'll add a third constant to the spec.",
          "Revised the HLD: **Three constants**. Approve it when it looks right.",
        ],
      });
    });

    it("answers a question about the spec under review instead of rewriting it", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [NO_QUESTIONS, SPEC_DRAFT, triage("answer", 0, "It exports `a` and `b`.")],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.writeSpec"]({ request: "export two constants" });

      const result = await handlers["session.chat"]({ message: "what does it export?", mode: "code" });

      expect(result.view.harness?.phase).toBe("SPEC_REVIEW");
      expect(result.view.harness?.chat.at(-1)).toMatchObject({ route: "answer", reply: ["It exports `a` and `b`."] });
    });

    it("starts over from the plan's review when asked mid-chunk, and the view follows", async () => {
      const root = await repo();
      await presentFirstChunk(root, {});
      const move = { action: "restart-plan", chunkId: null, note: null };
      const chat = start(root, { planner: [triage("session", 0, "Starting over from the plan.", move)] });

      const result = await chat.handlers["session.chat"]({
        message: "scrap it and start again from the plan",
        mode: "code",
      });

      expect(result.view.harness).toMatchObject({ phase: "PLAN_REVIEW", chunkId: null, presented: null });
      expect(result.view.harness?.plan.chunks.map((c) => c.status)).toEqual(["pending", "pending"]);
      expect(result.view.harness?.chat.at(-1)).toMatchObject({ route: "session", outcome: "done" });
      expect(result.notices).toEqual([
        "Took 1 chunk out of your files.",
        "Everything as it was is saved in the checkpoint `refs/larkcode/checkpoints/before-restart`, in case you want it back.",
        "Back at the LLD's review. Approve the LLD to start the chunks again, or tell me what to change.",
      ]);
    });

    it("says that the app has to be started again when it was running before the fix", async () => {
      const root = await repo();
      await presentFirstChunk(root, {});
      const fixed = {
        approach: "Fixed.",
        title: "Add src/a.mjs",
        intent: "Exports a.",
        files: [{ path: "src/a.mjs", content: A_FUNCTION }],
      };
      const startedAt = Date.now() - 47 * 60_000;
      const chat = start(
        root,
        {
          planner: [triage("quick", 5, "I'll fix it.")],
          chunker: [fixed],
          explainer: [explanation("src/a.mjs", 3, true)],
        },
        undefined,
        {
          terminals: () => [{ name: "Terminal 1", pid: 500, output: "" }],
          listProcesses: async () => [{ pid: 501, parentPid: 500, startedAt, command: "node server.js", cwd: root }],
        },
      );

      const { notices } = await chat.handlers["session.chat"]({ message: "a is wrong when I run it", mode: "code" });

      expect(notices.at(-1)).toContain(
        "Your app was already running before this change: `node server.js` in Terminal 1, started 47 minutes ago.",
      );
    });

    it("fixes the chunk on show when the user reports a problem with it mid-chunk", async () => {
      const root = await repo();
      await presentFirstChunk(root, {});
      const fixed = {
        approach: "Same constant, fixed.",
        title: "Add src/a.mjs",
        intent: "Exports a.",
        files: [{ path: "src/a.mjs", content: A_FUNCTION }],
      };
      // The planner sizes the fix as a quick change, which can't start mid-task: it becomes a fix of the chunk.
      const chat = start(root, {
        planner: [triage("quick", 50, "I'll fix it as its own chunk.")],
        chunker: [fixed],
        explainer: [explanation("src/a.mjs", 3, true)],
      });

      const result = await chat.handlers["session.chat"]({ message: "a is wrong when I run it", mode: "code" });

      expect(result.notices).toEqual([
        "**Add src/a.mjs** stays in your files as it is until the fix is ready.",
        "**Add src/a.mjs** (1 of 2) is in your files. Review it in the Changes tab, then approve it, reject it or go back.",
      ]);
      expect(result.view.harness).toMatchObject({
        phase: "AWAIT_DECISION",
        presented: { files: [{ file: "src/a.mjs", content: A_FUNCTION }] },
      });
      expect(result.view.harness?.plan.chunks[0]?.attempts).toEqual([
        expect.objectContaining({ kind: "fix", reason: expect.stringContaining("a is wrong when I run it") }),
      ]);
      const reply = result.view.harness?.chat.at(-1)?.reply ?? [];
      expect(reply[0]).toContain("I'm fixing it in the chunk on show");
      expect(reply.join("\n")).not.toContain("as its own chunk");
    });

    it("rewrites the plan from the user's note when starting over from it", async () => {
      const root = await repo();
      await presentFirstChunk(root, {});
      const move = { action: "restart-plan", chunkId: null, note: "One chunk only." };
      const chat = start(root, {
        planner: [triage("session", 0, "Starting over with one chunk.", move)],
        chunker: [PLAN],
      });

      const result = await chat.handlers["session.chat"]({ message: "redo the plan as one chunk", mode: "code" });

      expect(result.view.harness?.phase).toBe("PLAN_REVIEW");
      expect(result.notices.at(-1)).toMatch(/^Wrote a new LLD/);
      expect(result.view.harness?.chat.at(-1)).toMatchObject({ startsOver: true });
    });

    it("after a new task, never shows the planner the old conversation and starts a request it 'answered'", async () => {
      const root = await repo();
      const { handlers } = await presentFirstChunk(root, {});
      await handlers["session.restart"]({ to: "fresh" });
      const planner = scriptedProvider([JSON.stringify(triage("answer", 300, "Spec approved. Drafting the plan."))]);
      const service = createSessionService({
        projectRoot: root,
        env: async () => process.env,
        providerFor: () => planner.provider,
        trustFile: join(root, "..", "trusted-endpoints.json"),
        notify: () => {},
      });
      services.push(service);

      const result = await service.handlers["session.chat"]({ message: "build a todo app", mode: "code" });

      const prompt = planner.requests[0]?.messages[0]?.content ?? "";
      expect(prompt).not.toContain("export two constants");
      expect(prompt).toContain("Anything the conversation says about an earlier HLD");
      const last = result.view.harness?.chat.at(-1);
      expect(last).toMatchObject({ route: "offer", offer: { status: "open", request: "build a todo app" } });
      expect(last?.reply.join(" ")).not.toContain("Spec approved");
      expect(result.view.harness?.chat.at(-2)).toMatchObject({ startsOver: true });
    });

    it("starts over from the spec from a chunk's decision", async () => {
      const root = await repo();
      const { handlers } = await presentFirstChunk(root, {});

      const result = await handlers["session.restart"]({ to: "spec" });

      expect(result.view.harness).toMatchObject({ phase: "SPEC_REVIEW", chunkId: null });
      expect(result.view.harness?.plan.chunks).toEqual([]);
      expect(result.view.harness?.chat.at(-1)).toMatchObject({
        trigger: { type: "action", label: "Start fresh from the HLD" },
      });
    });

    it("goes back to an earlier chunk", async () => {
      const root = await repo();
      const { handlers } = await presentFirstChunk(root, { explainer: [explanation("src/b.mjs", 2, false)] });
      const approved = await handlers["session.approve"]({});
      expect(approved.view.harness?.chunkId).toBe("002");

      const result = await handlers["session.goToChunk"]({ chunkId: "001" });

      expect(result.view.harness).toMatchObject({
        phase: "AWAIT_DECISION",
        chunkId: "001",
        keptChunks: [{ chunkId: "002", isApproved: false }],
      });
      expect(result.notices[0]).toMatch(/^Took 1 later chunk out of your files and kept it/);
      expect(await handlers["session.changedSinceApproval"]({})).toBe(false);

      // Forward again: the kept chunk comes back without asking the models.
      const forward = await handlers["session.goToChunk"]({ chunkId: "002" });
      expect(forward.view.harness).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "002", keptChunks: [] });
      expect(forward.notices).toEqual(["**Add src/b.mjs** is back in your files."]);
    });

    it("saves a big request while a task is under way, and leaves the task as it is", async () => {
      const root = await repo();
      const { handlers } = await presentFirstChunk(root, {});
      // The first chunk's session already used the planner's scripted replies, so give the chat its own.
      const chat = start(root, { planner: [triage("plan", 300, "Let's finish this task first.")] });

      const result = await chat.handlers["session.chat"]({ message: "now add a web UI", mode: "code" });

      expect(result.view.harness?.phase).toBe("AWAIT_DECISION");
      expect(result.view.harness?.chat.at(-1)).toMatchObject({ route: "session" });
      expect(result.view.harness?.bigRequests).toMatchObject([{ request: "now add a web UI" }]);
      expect((await handlers["session.getView"]({})).harness?.chunkId).toBe("001");
    });

    it("streams a model's reasoning to the client and keeps it in the turn", async () => {
      const root = await repo();
      const reply = JSON.stringify(triage("answer", 0, "Yes."));
      const thinking: ModelProvider = {
        id: "fake:thinking",
        capabilities: { maxContext: 1_000_000, structuredOutput: "native" },
        generateText: async (request) => {
          request.onReasoning?.("Let me look. ");
          request.onReasoning?.("Only a README.");
          return { text: reply, usage: {}, finishReason: "stop", warnings: [] };
        },
      };
      const sent: Array<{ name: string; params: unknown }> = [];
      const service = createSessionService({
        projectRoot: root,
        env: async () => process.env,
        providerFor: () => thinking,
        trustFile: join(root, "..", "trusted-endpoints.json"),
        notify: (name, params) => sent.push({ name, params }),
      });
      services.push(service);
      await service.handlers["session.init"]({ mode: "pro" });

      const result = await service.handlers["session.chat"]({ message: "is it empty?", mode: "code" });

      expect(sent.filter((s) => s.name === "session.reasoning").map((s) => s.params)).toEqual([
        { delta: "Let me look. " },
        { delta: "Only a README." },
        { delta: "Assessment: answer in 0 lines." },
      ]);
      expect(result.view.harness?.chat[0]?.reasoning).toBe(
        "Let me look. Only a README.\n\nAssessment: answer in 0 lines.",
      );
    });

    it("folds every request made before the HLD into it, even after a draft that failed", async () => {
      const root = await repo();
      const first = start(root, { planner: [triage("plan", 300, "Attachments need a plan.")] });
      await first.handlers["session.init"]({ mode: "pro" });
      await first.handlers["session.chat"]({ message: "attach images to the chat", mode: "code" });
      // Drafting fails before anything is written (the planner has no reply left), so the request keeps waiting.
      await expect(first.handlers["session.takeOffer"]({ turnId: "t1", choice: "plan" })).rejects.toThrow();

      const second = start(root, {
        planner: [
          triage("plan", 200, "Terminal tabs need a plan too."),
          triage("answer", 0, "Yes, two windows work."),
          triage("session", 0, "Drafting the HLD.", { action: "draft-hld", chunkId: null, note: null }),
          NO_QUESTIONS,
          SPEC_DRAFT,
        ],
      });
      const offered = await second.handlers["session.chat"]({ message: "add terminal tabs", mode: "code" });
      const both = foldRequests(["attach images to the chat"], "add terminal tabs");
      expect(offered.view.harness?.chat.at(-1)).toMatchObject({
        route: "offer",
        offer: { status: "open", request: both },
      });
      expect(offered.view.harness?.chat.at(-1)?.reply).toContain(
        "This covers your earlier request too, which hasn't been started yet:\n- attach images to the chat",
      );
      // A question in between leaves the requests waiting.
      await second.handlers["session.chat"]({ message: "can two windows be open?", mode: "code" });

      const drafted = await second.handlers["session.chat"]({ message: "yes, write the plan", mode: "code" });

      expect(drafted.view.harness?.phase).toBe("SPEC_REVIEW");
      expect(drafted.view.harness?.request).toContain("1. attach images to the chat\n2. add terminal tabs");
      expect(drafted.view.harness?.chat.map((t) => t.offer?.status)).toEqual([
        "folded",
        undefined,
        "folded",
        undefined,
        "plan",
      ]);
    });

    it("writes the LLD as soon as the HLD is approved from the chat", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [
          NO_QUESTIONS,
          SPEC_DRAFT,
          triage("session", 0, "Approving it.", { action: "approve", chunkId: null, note: null }),
          ANSWER_KEY,
        ],
        chunker: [PLAN],
      });
      await handlers["session.init"]({ mode: "pro" });
      await handlers["session.writeSpec"]({ request: "export two constants" });

      const approved = await handlers["session.chat"]({ message: "approve it", mode: "code" });

      expect(approved.view.harness?.phase).toBe("PLAN_REVIEW");
      expect(approved.view.harness?.plan.chunks).toHaveLength(2);
    });

    it("goes back to the HLD from the chat once it is approved, and refuses a move that isn't possible yet", async () => {
      const root = await repo();
      // The LLD fails, so the session stays between the two designs.
      const setup = start(root, { planner: [NO_QUESTIONS, SPEC_DRAFT, API_DOWN] });
      await setup.handlers["session.init"]({ mode: "pro" });
      await setup.handlers["session.writeSpec"]({ request: "export two constants" });
      await setup.handlers["session.approve"]({});
      const chat = start(root, {
        planner: [
          triage("session", 0, "Going back to the HLD.", { action: "back", chunkId: null, note: null }),
          triage("session", 0, "Here are your manual tests.", { action: "manual-tests", chunkId: null, note: null }),
        ],
      });

      const back = await chat.handlers["session.chat"]({ message: "go back to the HLD to revise it", mode: "code" });

      expect(back.view.harness?.phase).toBe("SPEC_REVIEW");
      expect(back.view.harness?.chat.at(-1)).toMatchObject({ route: "session", outcome: "done" });
      expect(back.view.harness?.chat.at(-1)?.reply).toContain(
        "Back at the HLD's review. Approve it to plan again, or tell me what to change.",
      );

      const refused = await chat.handlers["session.chat"]({ message: "give me the manual tests", mode: "code" });

      expect(refused.view.harness?.phase).toBe("SPEC_REVIEW");
      expect(refused.view.harness?.chat.at(-1)).toMatchObject({
        route: "answer",
        reply: [expect.stringMatching(/^I can't write manual tests right now: /)],
      });
    });

    it("never passes on a planner reply's CLI commands", async () => {
      const root = await repo();
      const { handlers } = start(root, {
        planner: [triage("answer", 0, 'It is at the HLD. Run "larkcode lld" to go on.\n\nThe Plan tab shows it.')],
      });
      await handlers["session.init"]({ mode: "pro" });

      const result = await handlers["session.chat"]({ message: "where are we?", mode: "code" });

      expect(result.view.harness?.chat.at(-1)?.reply).toEqual(["It is at the HLD.\n\nThe Plan tab shows it."]);
    });

    it("records button presses and their failures in the chat", async () => {
      const root = await repo();
      const { handlers } = start(root, {});
      await handlers["session.init"]({ mode: "pro" });

      await expect(handlers["session.approve"]({})).rejects.toThrow("Can't approve anything now");

      const { harness } = await handlers["session.getView"]({});
      expect(harness?.chat).toEqual([
        expect.objectContaining({
          trigger: { type: "action", label: "Approve" },
          outcome: "failed",
          reply: [expect.stringContaining("Can't approve anything now")],
        }),
      ]);
    });
  });
  describe("compacting and clearing the conversation", () => {
    const longTurn = (text: string): Omit<ChatTurn, "id"> => ({
      ts: "2026-12-27T10:00:00.000Z",
      trigger: { type: "message", text, mode: "code" },
      route: "answer",
      reasoning: "",
      steps: [],
      reply: ["word ".repeat(400)],
      outcome: "done",
    });

    it("compacts with the planner, also in explain mode with the explainer, and says what it saved", async () => {
      const root = await repo();
      const { handlers, requests } = start(root, {
        planner: [{ summary: "Use tabs." }],
        explainer: [{ summary: "Use tabs, not spaces." }],
      });
      await handlers["session.init"]({ mode: "learn", provider: "anthropic" });
      await recordChatTurn(root, longTurn("Use tabs"));

      const compacted = await handlers["session.compactChat"]({ focus: "indentation" });

      expect(requests.get("planner")?.at(-1)?.messages[0]?.content).toContain("keep this above all: indentation");
      expect(compacted.view.harness?.chat.at(-1)).toMatchObject({
        trigger: { type: "action", label: "Compact the conversation: indentation" },
        route: "context",
        outcome: "done",
        reply: [expect.stringMatching(/^Compacted 1 exchange, from about /)],
      });
      expect((await new HarnessStore(root).readChat()).summary).toEqual({ through: "t1", text: "Use tabs." });

      const again = await handlers["session.compactChat"]({});
      expect(again.notices[0]).toContain("nothing to compact");

      await handlers["session.setChatMode"]({ mode: "explain" });
      await recordChatTurn(root, longTurn("Not spaces"));
      await handlers["session.compactChat"]({});
      expect((await new HarnessStore(root).readChat()).summary?.text).toBe("Use tabs, not spaces.");
    });

    it("clears what the models are told and leaves the task as it is", async () => {
      const root = await repo();
      const { handlers, presented } = await presentFirstChunk(root);

      const cleared = await handlers["session.clearChat"]({});

      const before = presented.view.harness;
      expect(cleared.view.harness).toMatchObject({
        phase: before?.phase,
        chunkId: before?.chunkId,
        plan: before?.plan,
      });
      expect(cleared.view.harness?.chat.length).toBe((before?.chat.length ?? 0) + 1);
      const conversation = splitAtSummary(await new HarnessStore(root).readChat());
      expect(conversation).toEqual({ summary: undefined, summarized: [], recent: [] });
    });
  });

  describe("explain mode", () => {
    it("explains a message, keeps its notes on the code as margin notes, and changes nothing else", async () => {
      const { handlers, presented } = await presentFirstChunk(await repo(), {
        explainer: [
          {
            reply: "`a` is a constant the next chunk imports.",
            notes: [{ file: "src/a.mjs", range: { startLine: 1, endLine: 1 }, kind: "block", text: "The constant." }],
          },
        ],
      });
      const before = presented.view.harness;
      const switched = await handlers["session.setChatMode"]({ mode: "explain" });
      expect(switched.view.harness?.chatMode).toBe("explain");

      // The client may still say "code": the saved mode wins.
      const result = await handlers["session.chat"]({ message: "what is a?", mode: "code" });

      expect(result.view.harness).toMatchObject({ phase: before?.phase, chunkId: before?.chunkId, plan: before?.plan });
      expect(result.view.harness?.chat.at(-1)).toMatchObject({
        trigger: { type: "message", text: "what is a?", mode: "explain" },
        route: "explain",
        outcome: "done",
        reply: [
          "`a` is a constant the next chunk imports.",
          expect.stringContaining("Saved 1 margin note on `src/a.mjs`"),
        ],
      });
      expect(await handlers["session.listFiles"]({})).toContainEqual({ path: "src/a.mjs", noteCount: 1 });
      expect(await handlers["session.readFile"]({ path: "src/a.mjs" })).toMatchObject({
        content: A,
        notes: [{ text: "The constant.", source: "explain", range: { startLine: 1, endLine: 1 } }],
      });
    });

    it("explains the lines the user selected, with the message, and keeps the selection on the turn", async () => {
      const { handlers, requests } = await presentFirstChunk(await repo(), {
        explainer: [
          {
            reply: "It exports `a`.",
            notes: [{ file: "src/a.mjs", range: { startLine: 1, endLine: 1 }, kind: "line", text: "Exports a." }],
          },
        ],
      });
      const code = { file: "src/a.mjs", range: { startLine: 1, endLine: 1 }, view: "file" as const, text: A.trim() };

      const result = await handlers["session.chat"]({ message: "why export it?", mode: "explain", code });

      const prompt = requests.get("explainer")?.at(-1)?.messages[0]?.content ?? "";
      expect(prompt).toContain(
        "The user selected line 1 of src/a.mjs, as the file is now:\n```\n1 | export const a = 1;\n```\n\n" +
          "Their message is about those lines:\nwhy export it?",
      );
      expect(result.view.harness?.chat.at(-1)).toMatchObject({
        trigger: { type: "message", text: "why export it?", mode: "explain", code },
        route: "explain",
      });
    });

    it("refuses every action that would change something until the user leaves explain mode", async () => {
      const { handlers } = await presentFirstChunk(await repo(), { explainer: [explanation("src/b.mjs", 2, false)] });
      await handlers["session.setChatMode"]({ mode: "explain" });
      const params: Partial<Record<SessionMethod, unknown>> = {
        "session.init": { mode: "pro" },
        "session.writeSpec": { request: "x" },
        "session.takeOffer": { turnId: "t1", choice: "plan" },
        "session.approve": {},
        "session.plan": {},
        "session.next": {},
        "session.back": { discardEdits: true },
        "session.reject": { discardEdits: true },
        "session.replan": {},
        "session.restart": { to: "plan" },
        "session.goToChunk": { chunkId: "001" },
        "session.startQuiz": {},
        "session.submitQuiz": { answers: ["a"] },
        "session.skipQuiz": {},
        "session.startManualTests": {},
        "session.checkManualTests": { numbers: [1], checked: true },
        "session.skipManualTests": {},
        "session.reexplain": {},
        "session.placeFix": { fixId: "fix-1", place: "next" },
        "session.changeRequest": { id: "big-1", change: { type: "remove" } },
        "session.startNextPlan": { id: "big-1" },
        "session.decideReviewItem": { item: 1, decision: "accept" },
        "session.answerReviewItem": { item: 1, category: "bug" },
        "session.revertCommit": { sha: "a".repeat(40) },
      };
      const writes = (Object.keys(EXPLAIN_MODE_ACCESS) as SessionMethod[]).filter(
        (method) => EXPLAIN_MODE_ACCESS[method] === "write",
      );
      expect(writes.toSorted()).toEqual(Object.keys(params).toSorted());
      for (const method of writes) {
        const call = handlers[method] as (p: unknown) => Promise<unknown>;
        await expect(call(params[method]), method).rejects.toThrow("Explain mode is read-only");
      }

      await handlers["session.setChatMode"]({ mode: "code" });
      const approved = await handlers["session.approve"]({});
      expect(approved.view.harness?.chunkId).toBe("002");
      // The approved chunk's explanation is kept as a margin note.
      expect(await handlers["session.readFile"]({ path: "src/a.mjs" })).toMatchObject({
        notes: [{ text: "What this does.", source: "chunk", chunkId: "001" }],
      });
    });
  });
});

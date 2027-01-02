import {
  type ActionResult,
  type ApiKeysView,
  createMemoryTransportPair,
  createRpcClient,
  type HarnessView,
  type MethodHandlers,
  type RpcClient,
  type RpcServer,
  type SessionView,
  serveRpc,
} from "@larkcode/rpc";
import type { ChatTurn, Chunk, PlanChunk, ProjectSettings } from "@larkcode/schema";
import { screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";

class FakeUserError extends Error {}

/** Throws from a fake handler like a `LarkCodeError`: the UI shows the message. */
export function userError(message: string): never {
  throw new FakeUserError(message);
}

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

export const SUM = "export function sum(a, b) {\n  return a + b;\n}\n";

export const planChunk = (id: string, status: PlanChunk["status"] = "pending"): PlanChunk => ({
  id,
  title: `Chunk ${id} title`,
  intent: `Adds piece ${id}.`,
  files: ["src/sum.js"],
  estLines: 3,
  dependsOn: [],
  verify: "node test.js",
  status,
  attempts: [],
  boilerplate: false,
});

export const CHUNK: Chunk = {
  id: "001",
  baseSha: SHA_A,
  appliedSha: SHA_B,
  source: "answer-key",
  changes: [
    {
      file: "src/sum.js",
      patch: "--- /dev/null\n+++ b/src/sum.js\n@@ -0,0 +1,3 @@\n+export function sum(a, b) {\n+  return a + b;\n+}\n",
    },
  ],
  summary: "Adds a sum function.",
  annotations: [
    { file: "src/sum.js", range: { startLine: 1, endLine: 3 }, kind: "block", text: "Declares sum." },
    { file: "src/sum.js", range: { startLine: 2, endLine: 2 }, kind: "why", text: "Plain addition is enough." },
  ],
  whyNotes: [{ decision: "A function declaration", alternative: "an arrow function", reason: "It hoists." }],
  next: { title: "Use sum", summary: "Totals a list.", connectsVia: "the sum export" },
  verify: "node test.js",
};

/** What the API keys dialog shows by default: one key from the environment, one saved, one missing. */
export const API_KEYS: ApiKeysView = {
  canSave: true,
  keys: [
    { name: "ANTHROPIC_API_KEY", saved: false, inEnvironment: true, inKeysFile: false },
    { name: "OPENAI_API_KEY", saved: true, inEnvironment: false, inKeysFile: false },
    { name: "GOOGLE_GENERATIVE_AI_API_KEY", saved: false, inEnvironment: false, inKeysFile: false },
  ],
};

/** The project's settings in the default harness view: the learn preset with a planner model. */
export const SETTINGS: ProjectSettings = {
  mode: "learn",
  depth: "teach",
  quiz: { mode: "gated", passThreshold: 0.8 },
  manualTests: { mode: "off" },
  budget: { targetMin: 30, targetMax: 50, boilerplateMax: 150 },
  models: { planner: { provider: "anthropic", model: "claude-sonnet-4-5" } },
  skills: { builtin: true },
  design: { review: true },
  chunks: { loop: true, review: true },
};

/** A finished chat turn started by a message; override any field. */
export function chatTurn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: "t1",
    ts: "2026-12-09T10:00:00.000Z",
    trigger: { type: "message", text: "Add a sum function", mode: "code" },
    route: "quick",
    reasoning: "One small function in src/sum.js.",
    steps: [
      { kind: "step", text: "Reading the project and the conversation..." },
      { kind: "step", text: "Planning the chunks..." },
    ],
    reply: ["I'll add `sum` to src/sum.js.", "Planned **Sum numbers** in 1 chunk."],
    outcome: "done",
    ...overrides,
  };
}

/** A harness view at `phase` with a two-chunk plan; override any field. */
export function harnessView(overrides: Partial<HarnessView> = {}): HarnessView {
  return {
    phase: "AWAIT_DECISION",
    mode: "learn",
    chunkId: "001",
    request: "sum numbers",
    spec: "# Spec\n\nSum numbers.",
    lld: null,
    plan: { chunks: [planChunk("001", "presented"), planChunk("002")] },
    presented: { chunk: CHUNK, position: 1, total: 2, files: [{ file: "src/sum.js", content: SUM }] },
    quiz: { mode: "gated", passThreshold: 0.8, rounds: [] },
    manualTests: { mode: "off", note: null, prerequisites: [], tests: [], isWritten: false, testData: [] },
    review: null,
    pendingReviewItems: [],
    keptChunks: [],
    waitingFixes: [],
    bigRequests: [],
    replan: null,
    layout: { preset: "learner" },
    settings: SETTINGS,
    chat: [],
    chatMode: "code",
    resume: null,
    ...overrides,
  };
}

export function sessionView(harness: HarnessView | null = harnessView()): SessionView {
  return { projectRoot: "/work/demo", projectName: "demo", harness };
}

export function result(view: SessionView, notices: string[] = []): ActionResult {
  return { notices, view };
}

/** No ChatGPT account signed in. */
export const CHATGPT_STATUS = { isSignedIn: false, email: null } as const;

/** A GitHub connection with no token. */
export const GITHUB_STATUS = {
  tokenSource: "none",
  canSave: true,
  login: null,
  scopes: null,
  error: null,
  writeAccess: "off",
} as const;

/** A client connected to fake handlers (spies), and the server, to send notifications. */
export function fakeSession(overrides: Partial<MethodHandlers> = {}): {
  client: RpcClient;
  server: RpcServer;
  handlers: MethodHandlers;
} {
  const view = sessionView();
  const done = async () => result(view);
  let shellsStarted = 0;
  const handlers: MethodHandlers = {
    "app.listRecentProjects": vi.fn(async () => []),
    "app.currentProject": vi.fn(async () => null),
    "app.chooseProject": vi.fn(async () => null),
    "app.openProject": vi.fn(async () => view),
    "app.listApiKeys": vi.fn(async () => API_KEYS),
    "app.saveApiKey": vi.fn(async () => API_KEYS),
    "app.removeApiKey": vi.fn(async () => API_KEYS),
    "app.exportLayout": vi.fn(async () => ({ path: null })),
    "app.importLayout": vi.fn(async () => null),
    "app.language": vi.fn(async () => ({ setting: null, language: "en" as const })),
    "app.setLanguage": vi.fn(async ({ setting }: { setting: "en" | "ja" | null }) => ({
      setting,
      language: setting ?? ("en" as const),
    })),
    "app.chatGptStatus": vi.fn(async () => CHATGPT_STATUS),
    "app.signInToChatGpt": vi.fn(async () => ({ isSignedIn: true, email: "jo@example.com" })),
    "app.cancelChatGptSignIn": vi.fn(async () => null),
    "app.signOutOfChatGpt": vi.fn(async () => ({ isConfirmed: true })),
    "app.githubStatus": vi.fn(async () => GITHUB_STATUS),
    "app.saveGitHubToken": vi.fn(async () => ({ ...GITHUB_STATUS, tokenSource: "app" as const, login: "octo" })),
    "app.removeGitHubToken": vi.fn(async () => GITHUB_STATUS),
    "app.setGitHubWriteAccess": vi.fn(async ({ access }) => ({ ...GITHUB_STATUS, writeAccess: access })),
    "app.commandApproval": vi.fn(async () => ({ approval: "ask" as const })),
    "app.setCommandApproval": vi.fn(async (params) => params),
    "app.chatContext": vi.fn(async () => ({ folders: [], repositories: [] })),
    "app.attachFolder": vi.fn(async () => ({ folders: ["/Users/jw/notes"], repositories: [] })),
    "app.attachRepository": vi.fn(async ({ repository }) => ({ folders: [], repositories: [repository] })),
    "app.detachContext": vi.fn(async () => ({ folders: [], repositories: [] })),
    "session.getView": vi.fn(async () => view),
    "session.init": vi.fn(done),
    "session.writeSpec": vi.fn(done),
    "session.chat": vi.fn(done),
    "session.compactChat": vi.fn(done),
    "session.clearChat": vi.fn(done),
    "session.setChatMode": vi.fn(done),
    "session.listFiles": vi.fn(async () => []),
    "session.readFile": vi.fn(async ({ path }) => ({ path, content: "", notes: [], summary: null })),
    "session.chunkCommits": vi.fn(async () => []),
    "session.changedSinceApproval": vi.fn(async () => false),
    "session.tokenUsage": vi.fn(async () => ({
      total: { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      byRole: [],
    })),
    "session.contextUsage": vi.fn(async () => ({
      chat: null,
      byRole: [],
      conversation: { summarizedTurns: 0, recentTurns: 0 },
    })),
    "session.revertCommit": vi.fn(done),
    "session.readAttachment": vi.fn(async () => ({ mediaType: "image/png" as const, data: "iVBORw0KGgo=" })),
    "session.takeOffer": vi.fn(done),
    "session.approve": vi.fn(done),
    "session.plan": vi.fn(done),
    "session.next": vi.fn(done),
    "session.back": vi.fn(done),
    "session.reject": vi.fn(done),
    "session.replan": vi.fn(done),
    "session.restart": vi.fn(done),
    "session.goToChunk": vi.fn(done),
    "session.startQuiz": vi.fn(done),
    "session.submitQuiz": vi.fn(done),
    "session.skipQuiz": vi.fn(done),
    "session.startManualTests": vi.fn(done),
    "session.checkManualTests": vi.fn(done),
    "session.skipManualTests": vi.fn(done),
    "session.reexplain": vi.fn(done),
    "session.decideReviewItem": vi.fn(done),
    "session.answerReviewItem": vi.fn(done),
    "session.saveLayout": vi.fn(done),
    "session.placeFix": vi.fn(done),
    "session.changeRequest": vi.fn(done),
    "session.startNextPlan": vi.fn(done),
    "session.saveSettings": vi.fn(done),
    "session.checkModels": vi.fn(async () => []),
    "session.listModels": vi.fn(async () => ({ models: [], from: "account" as const, problem: null })),
    "session.answerQuestion": vi.fn(async () => null),
    "session.cancel": vi.fn(async () => null),
    "session.recover": vi.fn(done),
    "session.discardResume": vi.fn(done),
    "terminal.list": vi.fn(async () => []),
    // Each new shell gets the next id (terminal-1, terminal-2, ...); reattaching returns the id it was given.
    "terminal.open": vi.fn(async ({ terminalId }) => ({
      terminalId: terminalId ?? `terminal-${++shellsStarted}`,
      shell: "/bin/zsh",
      cwd: view.projectRoot,
      backlog: "",
    })),
    "terminal.write": vi.fn(async () => null),
    "terminal.resize": vi.fn(async () => null),
    "terminal.kill": vi.fn(async () => null),
    ...overrides,
  };
  const [clientEnd, serverEnd] = createMemoryTransportPair();
  const server = serveRpc({
    transport: serverEnd,
    handlers,
    isUserError: (err): err is Error => err instanceof FakeUserError,
    onBug: (err) => {
      throw err;
    },
  });
  return { client: createRpcClient(clientEnd), server, handlers };
}

/**
 * The workspace panel named `name`, once its content is there: dockview shows a panel's frame first and fills it a
 * moment later, which a busy computer makes long enough to matter.
 */
export function findPanel(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const panel = screen.getByRole("region", { name });
    if (panel.querySelector(".dv-react-part")?.childElementCount === 0) throw new Error(`${name} is still empty`);
    return panel;
  });
}

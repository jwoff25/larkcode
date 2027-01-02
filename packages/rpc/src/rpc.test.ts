import { describe, expect, it, vi } from "vitest";
import { createRpcClient, RpcCallError } from "./client.js";
import {
  ApiKeysViewSchema,
  type MethodHandlers,
  QuizRoundViewSchema,
  RPC_METHODS,
  type SessionView,
} from "./contract.js";
import { createMemoryTransportPair } from "./memory-transport.js";
import { RPC_ERROR_CODES, type RpcTransport } from "./protocol.js";
import { serveRpc } from "./server.js";

class UserFacingError extends Error {}

const VIEW: SessionView = { projectRoot: "/work/demo", projectName: "demo", harness: null };
const done = { notices: [], view: VIEW };
const GITHUB = {
  tokenSource: "none",
  canSave: true,
  login: null,
  scopes: null,
  error: null,
  writeAccess: "off",
} as const;

function handlers(overrides: Partial<MethodHandlers> = {}): MethodHandlers {
  const result = async () => done;
  return {
    "app.language": async () => ({ setting: null, language: "en" }),
    "app.setLanguage": async ({ setting }) => ({ setting, language: setting ?? "en" }),
    "app.listRecentProjects": async () => [],
    "app.currentProject": async () => null,
    "app.chooseProject": async () => null,
    "app.openProject": async () => VIEW,
    "app.listApiKeys": async () => ({ canSave: false, keys: [] }),
    "app.saveApiKey": async () => ({ canSave: true, keys: [] }),
    "app.removeApiKey": async () => ({ canSave: true, keys: [] }),
    "app.exportLayout": async () => ({ path: null }),
    "app.importLayout": async () => null,
    "app.chatGptStatus": async () => ({ isSignedIn: false, email: null }),
    "app.signInToChatGpt": async () => ({ isSignedIn: true, email: null }),
    "app.cancelChatGptSignIn": async () => null,
    "app.signOutOfChatGpt": async () => ({ isConfirmed: true }),
    "app.githubStatus": async () => GITHUB,
    "app.saveGitHubToken": async () => GITHUB,
    "app.removeGitHubToken": async () => GITHUB,
    "app.setGitHubWriteAccess": async () => GITHUB,
    "app.commandApproval": async () => ({ approval: "ask" }),
    "app.setCommandApproval": async (params) => params,
    "app.chatContext": async () => ({ folders: [], repositories: [] }),
    "app.attachFolder": async () => ({ folders: [], repositories: [] }),
    "app.attachRepository": async () => ({ folders: [], repositories: [] }),
    "app.detachContext": async () => ({ folders: [], repositories: [] }),
    "session.getView": async () => VIEW,
    "session.init": result,
    "session.writeSpec": result,
    "session.chat": result,
    "session.compactChat": result,
    "session.clearChat": result,
    "session.setChatMode": result,
    "session.listFiles": async () => [{ path: "src/a.ts", noteCount: 1 }],
    "session.readFile": async ({ path }) => ({ path, content: "export const a = 1;\n", notes: [], summary: null }),
    "session.chunkCommits": async () => [],
    "session.changedSinceApproval": async () => false,
    "session.tokenUsage": async () => ({
      total: { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      byRole: [],
    }),
    "session.contextUsage": async () => ({
      chat: null,
      byRole: [],
      conversation: { summarizedTurns: 0, recentTurns: 0 },
    }),
    "session.revertCommit": result,
    "session.readAttachment": async () => ({ mediaType: "image/png", data: "iVBORw0KGgo=" }),
    "session.takeOffer": result,
    "session.approve": result,
    "session.plan": result,
    "session.next": result,
    "session.back": result,
    "session.reject": result,
    "session.replan": result,
    "session.restart": result,
    "session.goToChunk": result,
    "session.startQuiz": result,
    "session.submitQuiz": result,
    "session.skipQuiz": result,
    "session.startManualTests": result,
    "session.checkManualTests": result,
    "session.skipManualTests": result,
    "session.reexplain": result,
    "session.decideReviewItem": result,
    "session.answerReviewItem": result,
    "session.saveLayout": result,
    "session.placeFix": result,
    "session.changeRequest": result,
    "session.startNextPlan": result,
    "session.saveSettings": result,
    "session.checkModels": async () => [],
    "session.listModels": async () => ({ models: [], from: "account", problem: null }),
    "session.answerQuestion": async () => null,
    "session.cancel": async () => null,
    "session.recover": result,
    "session.discardResume": result,
    "terminal.list": async () => [{ terminalId: "terminal-1", shell: "/bin/zsh" }],
    "terminal.open": async () => ({ terminalId: "terminal-1", shell: "/bin/zsh", cwd: "/work/demo", backlog: "" }),
    "terminal.write": async () => null,
    "terminal.resize": async () => null,
    "terminal.kill": async () => null,
    ...overrides,
  };
}

function connect(overrides: Partial<MethodHandlers> = {}, onBug = vi.fn()) {
  const [clientEnd, serverEnd] = createMemoryTransportPair();
  const server = serveRpc({
    transport: serverEnd,
    handlers: handlers(overrides),
    isUserError: (err): err is Error => err instanceof UserFacingError,
    onBug,
  });
  return { client: createRpcClient(clientEnd), server, serverEnd, clientEnd, onBug };
}

/** Sends a raw message to the server and resolves with its first reply. */
function rawCall(clientEnd: RpcTransport, message: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    const stop = clientEnd.onMessage((reply) => {
      stop();
      resolve(reply);
    });
    clientEnd.send(message);
  });
}

describe("RPC over a memory transport", () => {
  it("calls a method with parsed params and resolves with its result", async () => {
    const approve = vi.fn(async () => done);
    const reject = vi.fn(async () => done);
    const { client } = connect({ "session.approve": approve, "session.reject": reject });

    await expect(client.call("session.approve", {})).resolves.toEqual(done);
    await client.call("session.reject", { reason: "  too complex ", discardEdits: false });

    expect(approve).toHaveBeenCalledWith({});
    expect(reject).toHaveBeenCalledWith({ reason: "too complex", discardEdits: false });
  });

  it("sends user errors with their message and the user-error code", async () => {
    const { client } = connect({
      "session.approve": async () => {
        throw new UserFacingError("Can't approve anything now: the session is at SPEC.");
      },
    });

    const failure = client.call("session.approve", {});

    await expect(failure).rejects.toThrow(RpcCallError);
    await expect(failure).rejects.toMatchObject({
      code: RPC_ERROR_CODES.userError,
      isUserError: true,
      message: "Can't approve anything now: the session is at SPEC.",
    });
  });

  it("hides the details of a bug from the client and reports it to the host", async () => {
    const bug = new TypeError("cannot read properties of undefined");
    const { client, onBug } = connect({
      "session.next": async () => {
        throw bug;
      },
    });

    await expect(client.call("session.next", {})).rejects.toMatchObject({
      code: RPC_ERROR_CODES.internalError,
      message: "Something went wrong inside LarkCode. The details are in the app's log.",
    });
    expect(onBug).toHaveBeenCalledWith(bug, "session.next");
  });

  it("rejects params that don't match the contract without running the handler", async () => {
    const back = vi.fn(async () => done);
    const { clientEnd } = connect({ "session.back": back });

    const reply = await rawCall(clientEnd, { jsonrpc: "2.0", id: 7, method: "session.back", params: {} });

    expect(reply).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: RPC_ERROR_CODES.invalidParams } });
    expect(back).not.toHaveBeenCalled();
  });

  it("answers an unknown method with method-not-found", async () => {
    const { clientEnd } = connect();

    const reply = await rawCall(clientEnd, { jsonrpc: "2.0", id: "a", method: "fs.readFile", params: {} });

    expect(reply).toEqual({
      jsonrpc: "2.0",
      id: "a",
      error: { code: RPC_ERROR_CODES.methodNotFound, message: "Unknown method: fs.readFile" },
    });
  });

  it("answers a malformed message with invalid-request and a null id", async () => {
    const { clientEnd } = connect();

    const reply = await rawCall(clientEnd, { hello: "world" });

    expect(reply).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: RPC_ERROR_CODES.invalidRequest, message: "Invalid JSON-RPC request" },
    });
  });

  it("rejects a result that doesn't match the contract", async () => {
    const [clientEnd, serverEnd] = createMemoryTransportPair();
    serverEnd.onMessage(() => serverEnd.send({ jsonrpc: "2.0", id: 1, result: { projectRoot: 42 } }));
    const client = createRpcClient(clientEnd);

    await expect(client.call("session.getView", {})).rejects.toMatchObject({
      code: RPC_ERROR_CODES.internalError,
      message: expect.stringContaining("invalid result for session.getView"),
    });
  });

  it("delivers notifications to listeners until they stop listening", async () => {
    const { client, server } = connect();
    const messages: string[] = [];
    const stop = client.on("session.progress", ({ message }) => messages.push(message));

    server.notify("session.progress", { message: "Building..." });
    await client.call("session.getView", {});
    stop();
    server.notify("session.progress", { message: "Explaining it..." });
    await client.call("session.getView", {});

    expect(messages).toEqual(["Building..."]);
  });

  it("reports and ignores a notification that breaks the contract", async () => {
    const [clientEnd, serverEnd] = createMemoryTransportPair();
    const problems: string[] = [];
    const client = createRpcClient(clientEnd, { onProtocolError: (p) => problems.push(p) });
    const listener = vi.fn();
    client.on("session.question", listener);

    serverEnd.send({ jsonrpc: "2.0", method: "session.question", params: { question: "" } });
    serverEnd.send({ jsonrpc: "2.0", method: "session.explode", params: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(listener).not.toHaveBeenCalled();
    expect(problems).toEqual([
      "invalid params for notification session.question",
      "received an unknown notification session.explode",
    ]);
  });

  it("refuses to send a notification that breaks the contract", () => {
    const { server } = connect();

    expect(() => server.notify("session.progress", { message: "" })).toThrow();
  });

  it("rejects calls still waiting when the client closes", async () => {
    const [clientEnd] = createMemoryTransportPair();
    const client = createRpcClient(clientEnd);

    const waiting = client.call("session.getView", {});
    client.close();

    await expect(waiting).rejects.toThrow("The connection to LarkCode was closed.");
  });
});

describe("the quiz view", () => {
  const prompt = {
    kind: "multiple-choice",
    prompt: "What is a?",
    concept: "constants",
    code: null,
    choices: ["1", "2"],
  };

  it("accepts an open round's questions without their answers", () => {
    const round = { graded: false, reexplanation: null, questions: [prompt] };
    expect(QuizRoundViewSchema.parse(round)).toEqual(round);
  });

  it("refuses an open round that carries an answer, so it can't reach the UI by mistake", () => {
    const leaky = (question: object) => ({ graded: false, reexplanation: null, questions: [question] });
    expect(QuizRoundViewSchema.safeParse(leaky({ ...prompt, correct: 0, explanation: "a is 1." })).success).toBe(false);
    const reasons = [
      { text: "1", why: "a is 1." },
      { text: "2", why: "That is b." },
    ];
    expect(QuizRoundViewSchema.safeParse(leaky({ ...prompt, choices: reasons })).success).toBe(false);
  });
});

describe("the API key methods", () => {
  const save = RPC_METHODS["app.saveApiKey"].params;

  it("accept one pasted token under a variable name, trimmed", () => {
    expect(save.parse({ name: "ANTHROPIC_API_KEY", value: "  sk-ant-1 \n" })).toEqual({
      name: "ANTHROPIC_API_KEY",
      value: "sk-ant-1",
    });
  });

  it.each([
    ["an empty key", { name: "A_KEY", value: "  " }],
    ["a key with spaces", { name: "A_KEY", value: "sk ant" }],
    ["a name that isn't a variable", { name: "my key", value: "x" }],
    ["a huge value", { name: "A_KEY", value: "x".repeat(5000) }],
  ])("refuse %s", (_label, params) => {
    expect(save.safeParse(params).success).toBe(false);
  });

  it("never carry a key back to the client", async () => {
    const statuses = ApiKeysViewSchema.safeParse({
      canSave: true,
      keys: [{ name: "A_KEY", saved: true, inEnvironment: false, inKeysFile: false, value: "sk-leak" }],
    });
    expect(statuses.success).toBe(false);
  });
});

describe("the terminal methods", () => {
  it("carry keystrokes and output both ways", async () => {
    const write = vi.fn(async () => null);
    const { client, server } = connect({ "terminal.write": write });
    const output = vi.fn();
    client.on("terminal.output", output);

    const opened = await client.call("terminal.open", { cols: 80, rows: 24 });
    await client.call("terminal.write", { terminalId: opened.terminalId, data: "ls\r" });
    server.notify("terminal.output", { terminalId: opened.terminalId, data: "a.ts\r\n" });
    await vi.waitFor(() => expect(output).toHaveBeenCalledWith({ terminalId: "terminal-1", data: "a.ts\r\n" }));

    expect(write).toHaveBeenCalledWith({ terminalId: "terminal-1", data: "ls\r" });
  });

  it("list the running terminals and reattach to one by id", async () => {
    const open = vi.fn(async () => ({ terminalId: "terminal-1", shell: "/bin/zsh", cwd: "/work/demo", backlog: "" }));
    const { client } = connect({ "terminal.open": open });

    expect(await client.call("terminal.list", {})).toEqual([{ terminalId: "terminal-1", shell: "/bin/zsh" }]);
    await client.call("terminal.open", { cols: 80, rows: 24, terminalId: "terminal-1" });

    expect(open).toHaveBeenCalledWith({ cols: 80, rows: 24, terminalId: "terminal-1" });
    await expect(client.call("terminal.open", { cols: 80, rows: 24, terminalId: "" })).rejects.toMatchObject({
      code: RPC_ERROR_CODES.invalidParams,
    });
  });

  it("refuse a size no screen has, and empty input", async () => {
    const { client } = connect();

    await expect(client.call("terminal.open", { cols: 0, rows: 24 })).rejects.toMatchObject({
      code: RPC_ERROR_CODES.invalidParams,
    });
    await expect(
      client.call("terminal.resize", { terminalId: "terminal-1", cols: 80, rows: 1.5 }),
    ).rejects.toMatchObject({
      code: RPC_ERROR_CODES.invalidParams,
    });
    await expect(client.call("terminal.write", { terminalId: "terminal-1", data: "" })).rejects.toMatchObject({
      code: RPC_ERROR_CODES.invalidParams,
    });
  });
});

describe("answering a review question", () => {
  const answer = RPC_METHODS["session.answerReviewItem"].params;

  it("takes a kind of edit or the user's own words, trimmed", () => {
    expect(answer.parse({ item: 2, category: "style" })).toEqual({ item: 2, category: "style" });
    expect(answer.parse({ item: 2, text: "  A refactor I haven't finished. " })).toEqual({
      item: 2,
      text: "A refactor I haven't finished.",
    });
  });

  it.each([
    ["a blank answer", { item: 1, text: "  " }],
    ["no answer", { item: 1 }],
    ["an unknown kind", { item: 1, category: "refactor" }],
    ["both a kind and words", { item: 1, category: "style", text: "x" }],
  ])("refuses %s", (_label, params) => {
    expect(answer.safeParse(params).success).toBe(false);
  });
});

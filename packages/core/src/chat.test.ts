import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import { type ChatAttachment, type ChatTurn, MAX_CHAT_STEPS, MAX_CHAT_TURNS, type Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { ATTACHMENTS_DIR, loadChatAttachments, saveChatAttachments } from "./attachments.js";
import {
  ChatTurnBuilder,
  chatHistory,
  currentTaskTurns,
  recordChatTurn,
  routeFor,
  type SessionMove,
  startNewTask,
  startQuickChange,
  type Triage,
  takeChatOffer,
  triageMessage,
} from "./chat.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { BUILD_SCRIPT, CHECKS, deliveringProject, item, LLD_DESIGN, outlined } from "./test-fixtures.js";
import { git, makeRepoWithCommit, PNG_BASE64, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const triage = (overrides: Partial<Triage> = {}): Triage => ({
  assessment: "One new export in src/sum.mjs.",
  route: "quick",
  estimatedChunks: 1,
  reply: "I'll add `sum` to src/sum.mjs.",
  session: null,
  ...overrides,
});

async function idleProject(): Promise<string> {
  const root = await tempDir();
  await makeRepoWithCommit(root);
  await initHarness(root);
  return root;
}

const plannerOnly = (replies: unknown[]) => {
  const planner = scriptedProvider(replies.map((r) => JSON.stringify(r)));
  return { planner, providerFor: (_role: Role) => planner.provider };
};

const turn = (overrides: Partial<Omit<ChatTurn, "id">> = {}): Omit<ChatTurn, "id"> => ({
  ts: "2026-12-09T10:00:00.000Z",
  trigger: { type: "message", text: "hello", mode: "code" },
  reasoning: "",
  steps: [],
  reply: ["Hi."],
  outcome: "done",
  ...overrides,
});

describe("triageMessage", () => {
  it("routes a small change as quick when the session is idle, with the project and the chat in the prompt", async () => {
    const root = await idleProject();
    await recordChatTurn(root, turn({ trigger: { type: "message", text: "What is this?", mode: "code" } }));
    const { planner, providerFor } = plannerOnly([triage()]);

    const result = await triageMessage(root, "Add a sum function", "code", { providerFor });

    expect(result).toMatchObject({ route: "quick", canStartWork: true, triage: { estimatedChunks: 1 } });
    const prompt = planner.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("The user's message:\nAdd a sum function");
    expect(prompt).toContain("User: What is this?\nLarkCode: Hi.");
    expect(prompt).toContain("No task is under way:");
  });

  it("only answers while a task is under way, and tells the planner what the task is", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { planner, providerFor } = plannerOnly([triage({ route: "plan", estimatedChunks: 8 })]);

    const result = await triageMessage(root, "Also add a web UI", "code", { providerFor });

    expect(result).toMatchObject({ route: "answer", canStartWork: false });
    const prompt = planner.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("A task is under way");
    expect(prompt).toContain("- 001 Chunk 001 (pending) <- current");
  });

  it("moves the session mid-task when the user asks to start over, and lists the moves in the prompt", async () => {
    const { root } = await deliveringProject(await tempDir());
    const move = { action: "restart-plan", chunkId: null, note: "Use bigger chunks." } as const;
    const { planner, providerFor } = plannerOnly([triage({ route: "session", estimatedChunks: 0, session: move })]);

    const result = await triageMessage(root, "Scrap this and start again from the plan", "code", { providerFor });

    expect(result).toMatchObject({ route: "session", triage: { session: move } });
    expect(planner.requests[0]?.system).toContain("restart-plan");
    expect(planner.requests[0]?.system).toContain("Never say you did something the route doesn't do");
  });

  it("reads a reply without a session move as having none", async () => {
    const root = await idleProject();
    const { session: _none, ...older } = triage({ route: "answer", estimatedChunks: 0 });
    const { providerFor } = plannerOnly([older]);

    const result = await triageMessage(root, "What is this?", "code", { providerFor });

    expect(result).toMatchObject({ route: "answer", triage: { session: null } });
  });

  it("quotes attached text files in the message and sends attached images with it", async () => {
    const root = await idleProject();
    const attachments = await loadChatAttachments(
      root,
      await saveChatAttachments(root, [
        { name: "error.log", data: Buffer.from("TypeError: x is undefined\n").toString("base64") },
        { name: "screen.png", data: PNG_BASE64 },
      ]),
    );
    const { planner, providerFor } = plannerOnly([triage({ route: "answer", estimatedChunks: 0 })]);

    await triageMessage(root, "Why does this fail?", "code", { providerFor, attachments });

    const message = planner.requests[0]?.messages[0];
    expect(message?.content).toContain(
      "The user's message:\nWhy does this fail?\n\nThe user attached an image: `screen.png`.",
    );
    expect(message?.content).toContain("The user attached the file `error.log`:\n```\nTypeError: x is undefined\n```");
    expect(message?.images).toEqual([{ mediaType: "image/png", data: PNG_BASE64 }]);
  });

  it("says plan mode in the prompt", async () => {
    const root = await idleProject();
    const { planner, providerFor } = plannerOnly([triage()]);
    await triageMessage(root, "Add a flag", "plan", { providerFor });
    expect(planner.requests[0]?.messages[0]?.content).toContain("plan mode");
  });
});

describe("routeFor", () => {
  const move = (action: SessionMove["action"]): Partial<Triage> => ({
    route: "session",
    session: { action, chunkId: null, note: null },
  });

  it("sends a 'quick' change over the chunk limit to a full plan", () => {
    expect(routeFor(triage({ estimatedChunks: 3 }), "SPEC")).toBe("quick");
    expect(routeFor(triage({ estimatedChunks: 4 }), "DONE")).toBe("plan");
    expect(routeFor(triage({ route: "plan" }), "SPEC")).toBe("plan");
    expect(routeFor(triage({ route: "answer", estimatedChunks: 0 }), "SPEC")).toBe("answer");
  });

  it("never starts work mid-task", () => {
    expect(routeFor(triage(), "AWAIT_DECISION")).toBe("answer");
    expect(routeFor(triage({ route: "plan" }), "QUIZ")).toBe("answer");
  });

  it("takes a change as feedback while something is under review, and still answers questions", () => {
    expect(routeFor(triage({ route: "quick" }), "SPEC_REVIEW")).toBe("feedback");
    expect(routeFor(triage({ route: "feedback" }), "PLAN_REVIEW")).toBe("feedback");
    expect(routeFor(triage({ route: "answer" }), "REPLAN_REVIEW")).toBe("answer");
  });

  it("moves the session from any phase of a task, but not before there is one", () => {
    for (const phase of ["SPEC_REVIEW", "PLAN_REVIEW", "AWAIT_DECISION", "QUIZ", "VERIFY", "DONE"] as const) {
      expect(routeFor(triage(move("restart-plan")), phase)).toBe("session");
    }
    expect(routeFor(triage(move("approve")), "SPEC")).toBe("answer");
    expect(routeFor(triage({ route: "session", session: null }), "AWAIT_DECISION")).toBe("answer");
  });

  it("starts new work when idle even if the planner chose to answer a request it sized as code", () => {
    expect(routeFor(triage({ route: "answer", estimatedChunks: 6 }), "SPEC")).toBe("plan");
    expect(routeFor(triage({ route: "answer", estimatedChunks: 2 }), "DONE")).toBe("quick");
    expect(routeFor(triage({ route: "answer", estimatedChunks: 6 }), "AWAIT_DECISION")).toBe("answer");
  });

  it("takes 'forget everything and build this' with no task yet as new work", () => {
    const fresh = {
      route: "session" as const,
      estimatedChunks: 0,
      session: { action: "start-fresh" as const, chunkId: null, note: "A debate site." },
    };
    expect(routeFor(triage(fresh), "SPEC")).toBe("plan");
    expect(routeFor(triage({ ...fresh, session: { ...fresh.session, note: null } }), "SPEC")).toBe("answer");
  });

  it("never treats feedback as feedback when nothing is under review", () => {
    expect(routeFor(triage({ route: "feedback" }), "AWAIT_DECISION")).toBe("answer");
    expect(routeFor(triage({ route: "feedback", estimatedChunks: 1 }), "DONE")).toBe("quick");
  });
});

describe("chatHistory", () => {
  it("leaves out everything before the task last started over", () => {
    const turns: ChatTurn[] = [
      {
        id: "t1",
        ...turn({ trigger: { type: "message", text: "build a debate site", mode: "code" }, reply: ["Plan approved."] }),
      },
      { id: "t2", ...turn({ trigger: { type: "action", label: "Start a new task" }, startsOver: true }) },
      { id: "t3", ...turn({ trigger: { type: "message", text: "build a todo app", mode: "code" } }) },
    ];

    expect(chatHistory(turns)).toEqual([{ user: "build a todo app", reply: "Hi." }]);
    expect(currentTaskTurns(turns).map((t) => t.id)).toEqual(["t2", "t3"]);
  });

  it("names an earlier message's attachments without sending them again", () => {
    const attachments: ChatAttachment[] = [{ kind: "text", id: `${"a".repeat(64)}.txt`, name: "notes.md", bytes: 5 }];
    const turns = [
      { id: "t1", ...turn({ trigger: { type: "message", text: "Read this", mode: "code", attachments } }) },
    ];

    expect(chatHistory(turns)).toEqual([{ user: "Read this [attached: notes.md]", reply: "Hi." }]);
  });

  it("keeps the last message turns, leaving out button presses", () => {
    const turns: ChatTurn[] = Array.from({ length: 10 }, (_, i) => ({
      id: `t${i + 1}`,
      ...turn({ trigger: { type: "message", text: `message ${i + 1}`, mode: "code" } }),
    }));
    turns.push({ id: "t11", ...turn({ trigger: { type: "action", label: "Approve" } }) });
    const history = chatHistory(turns);
    expect(history).toHaveLength(8);
    expect(history[0]?.user).toBe("message 3");
    expect(history.at(-1)?.user).toBe("message 10");
  });
});

describe("startQuickChange", () => {
  it("writes a short spec and a few-chunk plan through the usual steps, approving both, and stops before the chunk", async () => {
    const root = await idleProject();
    await writeFile(join(root, "build.mjs"), BUILD_SCRIPT);
    const planner = scriptedProvider([JSON.stringify(specDraftFixture({ build: CHECKS.build }))]);
    const chunker = scriptedProvider([
      JSON.stringify({
        design: { ...LLD_DESIGN, diagrams: [] },
        chunks: [outlined("001", ["src/sum.mjs"], [item("sum", "src/sum.mjs")])],
      }),
    ]);
    const providerFor = (role: Role) => (role === "planner" ? planner.provider : chunker.provider);

    const result = await startQuickChange(root, "Add a sum function", { providerFor, env: process.env });

    expect(result).toMatchObject({ chunkCount: 1, firstChunk: { id: "001" } });
    const store = new HarnessStore(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
    expect(await store.readText(HARNESS_FILES.request)).toBe("Add a sum function\n");
    // No clarifying questions: the spec is the planner's only call, and the plan has no answer key.
    expect(planner.requests).toHaveLength(1);
    expect(planner.requests[0]?.messages[0]?.content).toContain("quick change");
    expect(chunker.requests[0]?.messages[0]?.content).toContain("as few chunks as the line budget allows");
    const transitions = (await store.readLog()).flatMap((e) => (e.type === "transition" ? [e.to] : []));
    expect(transitions).toEqual(["SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN", "PLAN_REVIEW", "GENERATE_CHUNK"]);
  });

  it("refuses while another task is under way", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { providerFor } = plannerOnly([]);
    await expect(startQuickChange(root, "x", { providerFor, env: {} })).rejects.toThrow(LarkCodeError);
  });
});

describe("startNewTask", () => {
  it("clears the finished task but keeps the settings, log and chat, then waits for a request", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const config = await store.readConfig();
    await store.writeConfig({ ...config, budget: { ...config.budget, targetMax: 60 } });
    await mkdir(store.path("chunks/001"), { recursive: true });
    await writeFile(store.path("chunks/001/chunk.json"), "{}");
    await recordChatTurn(root, turn());
    const cursor = await store.readCursor();
    await store.writeCursor({ ...cursor, phase: "DONE", chunkId: null });

    expect(await startNewTask(root)).toBe(true);

    const after = await store.readCursor();
    expect(after).toMatchObject({ phase: "SPEC", chunkId: null });
    expect(after.approvedSha).not.toBe(cursor.approvedSha);
    expect(await store.readPlan()).toEqual({ chunks: [] });
    await expect(access(store.path("chunks"))).rejects.toThrow();
    await expect(access(store.path(HARNESS_FILES.request))).rejects.toThrow();
    expect((await store.readConfig()).budget.targetMax).toBe(60);
    expect((await store.readChat()).turns).toHaveLength(1);
    expect((await store.readLog()).at(-1)).toMatchObject({ type: "transition", from: "DONE", to: "SPEC" });
  });

  it("catches up an older project's .gitignore before the new task's checkpoint", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await rm(join(root, ".gitignore"), { force: true });
    await writeFile(join(root, ".env"), "SECRET=1\n");
    await store.writeCursor({ ...(await store.readCursor()), phase: "DONE", chunkId: null });

    await startNewTask(root);

    expect(await readFile(join(root, ".gitignore"), "utf8")).toContain(".env\n");
    const { approvedSha } = await store.readCursor();
    const files = git(root, "ls-tree", "-r", "--name-only", approvedSha ?? "").split("\n");
    expect(files).toContain(".gitignore");
    expect(files).not.toContain(".env");
  });

  it("does nothing at SPEC and refuses mid-task", async () => {
    expect(await startNewTask(await idleProject())).toBe(false);
    const { root } = await deliveringProject(await tempDir());
    await expect(startNewTask(root)).rejects.toThrow(/start a new task/);
  });
});

describe("chat turns", () => {
  it("builds a turn from steps, streamed reasoning and the reply, skipping repeats", () => {
    const builder = new ChatTurnBuilder(
      { type: "message", text: "Fix it", mode: "code" },
      new Date("2026-12-09T10:00:00Z"),
    );
    builder.addStep("step", "Building...");
    builder.addStep("step", "Building...");
    builder.addStep("question", "Which file?");
    builder.addReasoning("Looking at ");
    builder.addReasoning("the code.");
    builder.breakReasoning();
    builder.addReasoning("Second call.");
    builder.addReply("Done.", "  ");
    builder.route = "quick";

    expect(builder.finish("done")).toEqual({
      ts: "2026-12-09T10:00:00.000Z",
      trigger: { type: "message", text: "Fix it", mode: "code" },
      route: "quick",
      reasoning: "Looking at the code.\n\nSecond call.",
      steps: [
        { kind: "step", text: "Building..." },
        { kind: "question", text: "Which file?" },
      ],
      reply: ["Done."],
      outcome: "done",
    });
  });

  it("caps the steps a turn keeps", () => {
    const builder = new ChatTurnBuilder({ type: "action", label: "Next" }, new Date());
    for (let i = 0; i < MAX_CHAT_STEPS + 5; i++) builder.addStep("step", `step ${i}`);
    const { steps } = builder.finish("done");
    expect(steps).toHaveLength(MAX_CHAT_STEPS);
    expect(steps[0]?.text).toBe("step 5");
  });

  it("numbers turns, dismisses an open offer on the next message and keeps at most the last turns", async () => {
    const root = await idleProject();
    const offered = await recordChatTurn(root, turn({ route: "offer", offer: { request: "Big", status: "open" } }));
    expect(offered.id).toBe("t1");
    await recordChatTurn(root, turn({ trigger: { type: "action", label: "Approve" } }));
    const store = new HarnessStore(root);
    expect((await store.readChat()).turns[0]?.offer?.status).toBe("open");

    await recordChatTurn(root, turn());
    const { turns } = await store.readChat();
    expect(turns.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(turns[0]?.offer?.status).toBe("dismissed");

    await store.writeChat({
      mode: "explain",
      turns: Array.from({ length: MAX_CHAT_TURNS }, (_, i) => ({ id: `t${i + 1}`, ...turn() })),
    });
    const last = await recordChatTurn(root, turn());
    const capped = (await store.readChat()).turns;
    // Recording a turn keeps the chat's mode.
    expect((await store.readChat()).mode).toBe("explain");
    expect(last.id).toBe(`t${MAX_CHAT_TURNS + 1}`);
    expect(capped).toHaveLength(MAX_CHAT_TURNS);
    expect(capped[0]?.id).toBe("t2");
  });

  it("takes an open offer once", async () => {
    const root = await idleProject();
    const { id } = await recordChatTurn(
      root,
      turn({ route: "offer", offer: { request: "Build a blog", status: "open" } }),
    );

    expect(await takeChatOffer(root, id, "plan")).toEqual({ request: "Build a blog", attachments: [] });
    expect((await new HarnessStore(root).readChat()).turns[0]?.offer).toEqual({
      request: "Build a blog",
      status: "plan",
    });
    await expect(takeChatOffer(root, id, "quick")).rejects.toThrow(/isn't open any more/);
    await expect(takeChatOffer(root, "t99", "quick")).rejects.toThrow(LarkCodeError);
  });

  it("returns the files the offered request was sent with", async () => {
    const root = await idleProject();
    const [sketch] = await saveChatAttachments(root, [{ name: "sketch.png", data: PNG_BASE64 }]);
    const attachments = sketch ? [sketch] : [];
    const { id } = await recordChatTurn(
      root,
      turn({
        trigger: { type: "message", text: "Build this page", mode: "code", attachments },
        route: "offer",
        offer: { request: "Build this page", status: "open" },
      }),
    );

    expect(await takeChatOffer(root, id, "quick")).toEqual({ request: "Build this page", attachments });
  });

  it("deletes attached files once every turn that used them has left the chat", async () => {
    const root = await idleProject();
    const [shared, onlyOld] = await saveChatAttachments(root, [
      { name: "shared.txt", data: Buffer.from("shared").toString("base64") },
      { name: "old.txt", data: Buffer.from("old").toString("base64") },
    ]);
    if (!shared || !onlyOld) throw new Error("expected two attachments");
    const message = (attachments: ChatAttachment[]) =>
      turn({ trigger: { type: "message", text: "see attached", mode: "code", attachments } });
    const dir = new HarnessStore(root).path(ATTACHMENTS_DIR);

    await recordChatTurn(root, message([shared, onlyOld]));
    await recordChatTurn(root, message([shared]));
    for (let i = 0; i < MAX_CHAT_TURNS - 2; i++) await recordChatTurn(root, turn());
    expect(await readdir(dir)).toHaveLength(2);

    await recordChatTurn(root, turn());

    expect(await readdir(dir)).toEqual([shared.id]);
  });
});

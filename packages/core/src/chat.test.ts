import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import {
  type ChatAttachment,
  type ChatTurn,
  MAX_CHAT_STEPS,
  MAX_CHAT_TURNS,
  type Role,
  type SmallChange,
} from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { loadChatAttachments, saveChatAttachments } from "./attachments.js";
import {
  ChatTurnBuilder,
  foldRequests,
  pendingRequests,
  recordChatTurn,
  reopenChatOffer,
  resolveSessionMove,
  routeFor,
  type SessionMove,
  startNewTask,
  startSmallChange,
  startSplitChange,
  type Triage,
  takeChatOffer,
  triageMessage,
} from "./chat.js";
import { listChatFiles } from "./chat-files.js";
import { chatHistory, currentTaskTurns } from "./chat-history.js";
import type { DeliveryEvent } from "./chunk-writer.js";
import { nextChunk } from "./delivery.js";
import { LarkCodeError } from "./errors.js";
import { initHarness } from "./init.js";
import { ATTACHMENTS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";
import {
  BUILD_SCRIPT,
  CHECKS,
  deliveringProject,
  deliveryModels,
  EXPLANATIONS,
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  outlined,
  presentChunk,
  SUM_V1,
} from "./test-fixtures.js";
import { git, makeRepoWithCommit, PNG_BASE64, specDraftFixture, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

const triage = (overrides: Partial<Triage> = {}): Triage => ({
  assessment: "One new export in src/sum.mjs.",
  say: "",
  route: "quick",
  estimatedLines: 20,
  change: null,
  bigRequest: null,
  reply: "I'll add `sum` to src/sum.mjs.",
  session: null,
  tools: [],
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

    expect(result).toMatchObject({ route: "quick", canStartWork: true, triage: { estimatedLines: 20 } });
    const prompt = planner.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("The user's message:\nAdd a sum function");
    expect(prompt).toContain("User: What is this?\nLarkCode: Hi.");
    expect(prompt).toContain("No task is under way:");
  });

  it("saves a big request while a task is under way, and tells the planner what the task is", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { planner, providerFor } = plannerOnly([triage({ route: "plan", estimatedLines: 400 })]);

    const result = await triageMessage(root, "Also add a web UI", "code", { providerFor });

    // The planner meant to start it; LarkCode saves it instead, so the user never has to ask again.
    expect(result).toMatchObject({ route: "session", canStartWork: false, move: { action: "queue-plan", note: null } });
    const prompt = planner.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("A task is under way");
    expect(prompt).toContain("- 001 Chunk 001 (pending) <- current");
  });

  it("turns a quick change asked for while a chunk is on show into fixing that chunk", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env: process.env });
    const quick = triage({
      assessment: "The store isn't shared with the socket server.",
      reply: "I'll fix it as a chunk.",
    });
    const { planner, providerFor } = plannerOnly([quick]);

    const result = await triageMessage(root, "says this room has closed", "code", { providerFor });

    expect(result).toMatchObject({
      route: "session",
      move: {
        action: "fix-chunk",
        chunkId: null,
        note: "says this room has closed\n\nThe store isn't shared with the socket server.",
      },
      reply: expect.stringContaining("I'm fixing it in the chunk on show"),
    });
    expect(planner.requests[0]?.system).toContain("choose session fix-chunk");
    expect(planner.requests[0]?.messages[0]?.content).toContain("- fix-chunk: fix a problem the user found");
  });

  it.each([
    { files: ["src/other.mjs"], action: "queue-fix" },
    { files: ["src/sum.mjs"], action: "fix-chunk" },
  ])("turns a small mid-task change to $files into $action", async ({ files, action }) => {
    const { root } = await justInTimeProject(await tempDir());
    const models = deliveryModels([explanationReply("src/sum.mjs", 1, true)], [filesReply({ "src/sum.mjs": SUM_V1 })]);
    await presentChunk(root, { providerFor: models.providerFor, env: process.env });
    const change = { title: "Fix it", brief: "It is wrong.", files, verify: "Look.", checks: null };
    const { planner, providerFor } = plannerOnly([triage({ change })]);

    const result = await triageMessage(root, "something is off", "code", { providerFor });

    expect(result).toMatchObject({ route: "session", move: { action } });
    const prompt = planner.requests[0]?.messages[0]?.content;
    expect(prompt).toContain("Files it changes: src/sum.mjs.");
    expect(prompt).toContain("- queue-fix: plan a small fix");
  });

  it("makes a fix-chunk move the planner asks for while a chunk is on show, and refuses it otherwise", async () => {
    const { root } = await deliveringProject(await tempDir());
    const fix = { action: "fix-chunk", chunkId: null, note: "sum is wrong" } as const;
    const { providerFor } = plannerOnly([
      triage({ route: "session", estimatedLines: 0, session: fix }),
      triage({ route: "session", estimatedLines: 0, session: fix }),
    ]);

    const early = await triageMessage(root, "fix sum", "code", { providerFor });
    expect(early).toMatchObject({
      route: "answer",
      refusal: expect.stringContaining("I can't fix the chunk right now"),
    });

    await presentChunk(root, { providerFor: deliveryModels(EXPLANATIONS).providerFor, env: process.env });
    const result = await triageMessage(root, "fix sum", "code", { providerFor });
    expect(result).toMatchObject({ route: "session", move: fix });
    expect(result).not.toHaveProperty("reply");
  });

  it("moves the session mid-task when the user asks to start over, and lists the moves in the prompt", async () => {
    const { root } = await deliveringProject(await tempDir());
    const move = { action: "restart-plan", chunkId: null, note: "Use bigger chunks." } as const;
    const { planner, providerFor } = plannerOnly([triage({ route: "session", estimatedLines: 0, session: move })]);

    const result = await triageMessage(root, "Scrap this and start again from the plan", "code", { providerFor });

    expect(result).toMatchObject({ route: "session", triage: { session: move } });
    expect(planner.requests[0]?.system).toContain("restart-plan");
    expect(planner.requests[0]?.system).toContain("Never say you did something you didn't");
  });

  it("gives the planner the session's facts and the moves it can make, and refuses any other", async () => {
    const root = await idleProject();
    const store = new HarnessStore(root);
    await store.writeText(HARNESS_FILES.spec, "# Multi-project support\n");
    await store.writeCursor({ ...(await store.readCursor()), phase: "ANSWER_KEY" });
    const back = { action: "back", chunkId: null, note: null } as const;
    const tests = { action: "manual-tests", chunkId: null, note: null } as const;
    const { planner, providerFor } = plannerOnly([
      triage({ route: "session", estimatedLines: 0, session: back }),
      triage({ route: "session", estimatedLines: 0, session: tests, reply: "Done, here are your tests." }),
    ]);

    const result = await triageMessage(root, "go back to the HLD", "code", { providerFor });
    expect(result).toMatchObject({ route: "session", move: { action: "restart-spec" } });
    const prompt = planner.requests[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain('High Level Design (HLD): written "Multi-project support" and approved');
    expect(prompt).toContain("- restart-spec: go back to the HLD to revise it");
    expect(prompt).toContain("Session actions that are NOT possible right now");
    expect(planner.requests[0]?.system).toContain("Never tell them to run a larkcode command");

    const refused = await triageMessage(root, "give me manual tests", "code", { providerFor });
    expect(refused).toMatchObject({ route: "answer", refusal: expect.stringContaining("I can't write manual tests") });
  });

  it("reads a reply without a session move as having none", async () => {
    const root = await idleProject();
    const { session: _none, ...older } = triage({ route: "answer", estimatedLines: 0 });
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
    const { planner, providerFor } = plannerOnly([triage({ route: "answer", estimatedLines: 0 })]);

    await triageMessage(root, "Why does this fail?", "code", { providerFor, attachments });

    const message = planner.requests[0]?.messages[0];
    expect(message?.content).toContain(
      "The user's message:\nWhy does this fail?\n\nThe user attached an image: `screen.png` (stand-in `larkcode-file:screen.png`).",
    );
    expect(message?.content).toContain(
      "The user attached the file `error.log` (stand-in `larkcode-file:error.log`):\n```\nTypeError: x is undefined\n```",
    );
    expect(message?.images).toEqual([{ mediaType: "image/png", data: PNG_BASE64 }]);
  });

  it("says plan mode in the prompt", async () => {
    const root = await idleProject();
    const { planner, providerFor } = plannerOnly([triage()]);
    await triageMessage(root, "Add a flag", "plan", { providerFor });
    expect(planner.requests[0]?.messages[0]?.content).toContain("plan mode");
  });
});

describe("folding requests", () => {
  it("numbers several requests as one, and splits a folded request back into its parts", () => {
    expect(foldRequests([], "Add tabs")).toBe("Add tabs");
    const folded = foldRequests(["Attach images\nand files", "Format quizzes"], "Add tabs");
    expect(folded).toBe(
      "Several requests, all to be covered by one design:\n1. Attach images\n   and files\n2. Format quizzes\n3. Add tabs",
    );
    expect(foldRequests([folded], "Multiple windows")).toContain("4. Multiple windows");
    expect(foldRequests([folded], "Add tabs").match(/Add tabs/g)).toHaveLength(1);
  });
});

describe("resolveSessionMove", () => {
  const move = (action: SessionMove["action"], note: string | null = null): SessionMove => ({
    action,
    chunkId: null,
    note,
  });
  const at = async (phase: "ANSWER_KEY" | "SPEC_REVIEW" | "SPEC") => {
    const root = await idleProject();
    const store = new HarnessStore(root);
    await store.writeCursor({ ...(await store.readCursor()), phase });
    const { readSessionFacts } = await import("./chat-state.js");
    return readSessionFacts(store);
  };

  it("takes 'go back' from an approved HLD to the HLD's review", async () => {
    expect(resolveSessionMove(move("back"), await at("ANSWER_KEY"))).toEqual({ move: move("restart-spec") });
  });

  it("takes 'go back to the HLD' with changes as feedback while the HLD is under review", async () => {
    expect(resolveSessionMove(move("restart-spec", "Add tabs"), await at("SPEC_REVIEW"))).toEqual({ feedback: true });
  });

  it("refuses a move the session can't make, saying why", async () => {
    const result = resolveSessionMove(move("manual-tests"), await at("SPEC_REVIEW"));
    expect(result).toEqual({ refusal: expect.stringMatching(/^I can't write manual tests right now: /) });
  });
});

describe("routeFor", () => {
  const move = (action: SessionMove["action"]): Partial<Triage> => ({
    route: "session",
    session: { action, chunkId: null, note: null },
  });

  it("does a change of up to 200 lines as a quick one and plans a bigger one", () => {
    expect(routeFor(triage({ estimatedLines: 200 }), "SPEC")).toBe("quick");
    expect(routeFor(triage({ route: "plan", estimatedLines: 201 }), "DONE")).toBe("plan");
    expect(routeFor(triage({ route: "plan", estimatedLines: 0 }), "SPEC")).toBe("plan");
    expect(routeFor(triage({ route: "answer", estimatedLines: 0 }), "SPEC")).toBe("answer");
  });

  it("does a quick change that writes no lines, such as moving an image, without asking", () => {
    expect(routeFor(triage({ estimatedLines: 0 }), "SPEC")).toBe("quick");
    expect(routeFor(triage({ estimatedLines: 0 }), "DONE")).toBe("quick");
  });

  it("asks the user when the planner is unsure of the size, or its route and line count disagree", () => {
    expect(routeFor(triage({ route: "unsure", estimatedLines: 180 }), "SPEC")).toBe("unsure");
    expect(routeFor(triage({ estimatedLines: 201 }), "DONE")).toBe("unsure");
    expect(routeFor(triage({ route: "unsure", estimatedLines: 0 }), "SPEC")).toBe("unsure");
    expect(routeFor(triage({ route: "plan", estimatedLines: 90 }), "SPEC")).toBe("unsure");
    expect(routeFor(triage({ route: "unsure" }), "AWAIT_DECISION")).toBe("answer");
    expect(routeFor(triage({ route: "unsure" }), "SPEC_REVIEW")).toBe("feedback");
  });

  it("lets the user pick one chunk or a split in words, with no task yet", () => {
    expect(routeFor(triage(move("one-chunk")), "SPEC")).toBe("session");
    expect(routeFor(triage(move("split-chunks")), "DONE")).toBe("session");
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
    expect(routeFor(triage({ route: "answer", estimatedLines: 300 }), "SPEC")).toBe("plan");
    expect(routeFor(triage({ route: "answer", estimatedLines: 100 }), "DONE")).toBe("quick");
    expect(routeFor(triage({ route: "answer", estimatedLines: 300 }), "AWAIT_DECISION")).toBe("answer");
  });

  it("takes 'forget everything and build this' with no task yet as new work", () => {
    const fresh = {
      route: "session" as const,
      estimatedLines: 0,
      session: { action: "start-fresh" as const, chunkId: null, note: "A debate site." },
    };
    expect(routeFor(triage(fresh), "SPEC")).toBe("plan");
    expect(routeFor(triage({ ...fresh, session: { ...fresh.session, note: null } }), "SPEC")).toBe("answer");
  });

  it("never treats feedback as feedback when nothing is under review", () => {
    expect(routeFor(triage({ route: "feedback" }), "AWAIT_DECISION")).toBe("answer");
    expect(routeFor(triage({ route: "feedback", estimatedLines: 50 }), "DONE")).toBe("quick");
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

    expect(chatHistory(turns)).toEqual([
      { user: '(pressed the "Start a new task" button)', reply: "Hi." },
      { user: "build a todo app", reply: "Hi." },
    ]);
    expect(currentTaskTurns(turns).map((t) => t.id)).toEqual(["t2", "t3"]);
  });

  it("names an earlier message's attachments without sending them again", () => {
    const attachments: ChatAttachment[] = [{ kind: "text", id: `${"a".repeat(64)}.txt`, name: "notes.md", bytes: 5 }];
    const turns = [
      { id: "t1", ...turn({ trigger: { type: "message", text: "Read this", mode: "code", attachments } }) },
    ];

    expect(chatHistory(turns)).toEqual([{ user: "Read this [attached: notes.md]", reply: "Hi." }]);
  });

  it("keeps every turn, button presses and failures included", () => {
    const turns: ChatTurn[] = Array.from({ length: 12 }, (_, i) => ({
      id: `t${i + 1}`,
      ...turn({ trigger: { type: "message", text: `message ${i + 1}`, mode: "code" } }),
    }));
    turns.push({
      id: "t13",
      ...turn({ trigger: { type: "action", label: "Approve HLD" }, reply: ["Approved the HLD."] }),
    });
    turns.push({
      id: "t14",
      ...turn({ trigger: { type: "action", label: "Write the LLD" }, reply: ["Cancelled."], outcome: "cancelled" }),
    });
    const history = chatHistory(turns);
    expect(history).toHaveLength(14);
    expect(history[0]?.user).toBe("message 1");
    expect(history.at(-2)).toEqual({ user: '(pressed the "Approve HLD" button)', reply: "Approved the HLD." });
    expect(history.at(-1)?.reply).toBe("Cancelled.\n(this was cancelled)");
  });
});

describe("startSplitChange", () => {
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

    const result = await startSplitChange(root, "Add a sum function", { providerFor, env: process.env });

    expect(result).toMatchObject({ chunkCount: 1, firstChunk: { id: "001" } });
    const store = new HarnessStore(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
    expect(await store.readText(HARNESS_FILES.request)).toBe("Add a sum function\n");
    // No clarifying questions: the spec is the planner's only call, and the plan has no answer key.
    expect(planner.requests).toHaveLength(1);
    expect(planner.requests[0]?.messages[0]?.content).toContain("quick change");
    expect(chunker.requests[0]?.messages[0]?.content).toContain("one chunk for each separate feature or fix");
    const transitions = (await store.readLog()).flatMap((e) => (e.type === "transition" ? [e.to] : []));
    expect(transitions).toEqual(["SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN", "PLAN_REVIEW", "GENERATE_CHUNK"]);
  });

  it("refuses while another task is under way", async () => {
    const { root } = await deliveringProject(await tempDir());
    const { providerFor } = plannerOnly([]);
    await expect(startSplitChange(root, "x", { providerFor, env: {} })).rejects.toThrow(LarkCodeError);
  });
});

describe("startSmallChange", () => {
  const change: SmallChange = {
    title: "Fix the hero spacing and logo",
    brief: "- Halve the hero's top padding.\n- Point the logo at /logo.svg.",
    files: ["src/hero.css", "../outside.css", ".harness/config.json", "src/hero.css"],
    verify: "Open the home page.",
    checks: { build: CHECKS.build },
  };

  it("sets up one chunk for the whole request without calling a model", async () => {
    const root = await idleProject();

    const chunk = await startSmallChange(root, {
      request: "fix the spacing and the logo",
      change,
      estimatedLines: 12,
    });

    expect(chunk).toMatchObject({
      id: "001",
      title: "Fix the hero spacing and logo",
      intent: change.brief,
      files: ["src/hero.css"],
      estLines: 12,
      wholeRequest: true,
    });
    const store = new HarnessStore(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
    expect(await store.readPlan()).toEqual({ chunks: [chunk] });
    expect(await store.readLld()).toBe("");
    expect((await store.readConfig()).checks).toEqual({ build: CHECKS.build });
    const spec = await store.readText(HARNESS_FILES.spec);
    expect(spec).toContain("fix the spacing and the logo");
    expect(spec).toContain("Point the logo at /logo.svg.");
  });

  it("changes nothing and says why when the bug turns out not to be in the code", async () => {
    const root = await idleProject();
    await startSmallChange(root, { request: "the hero is still wrong", change });
    const message = "The hero is right in the code. Start your app again.";
    const claim = (id: string) => ({
      toolCalls: [{ id, name: "finish", input: { notTheCode: message } }],
      finishReason: "tool-calls" as const,
    });
    const { provider, requests } = scriptedProvider([claim("1"), claim("2")], { toolCalls: true, maxContext: 200_000 });
    const events: DeliveryEvent[] = [];

    const result = await nextChunk(root, { providerFor: () => provider, env: {}, onProgress: (e) => events.push(e) });

    expect(result).toMatchObject({ done: true, skipped: [{ id: "001" }] });
    expect(events).toContainEqual({ type: "fix-not-the-code", message });
    expect(requests[0]?.system).toContain("When the user reported a bug:");
  });

  it("works from the request alone when the planner left the change out, and keeps the project's own checks", async () => {
    const root = await idleProject();
    const store = new HarnessStore(root);
    const config = await store.readConfig();
    await store.writeConfig({ ...config, checks: { test: ["npm", "test"] } });

    const chunk = await startSmallChange(root, { request: "Fix the footer\n\nIt overlaps.", change: undefined });

    expect(chunk).toMatchObject({ title: "Fix the footer", intent: "Fix the footer\n\nIt overlaps.", files: [] });
    expect((await store.readConfig()).checks).toEqual({ test: ["npm", "test"] });
  });

  it("refuses while another task is under way", async () => {
    const { root } = await deliveringProject(await tempDir());
    await expect(startSmallChange(root, { request: "x", change: undefined })).rejects.toThrow(LarkCodeError);
  });
});

describe("a small change's title", () => {
  it.each([
    ["Fix main.rs, e.g. the loop. It never ends.", "Fix main.rs, e.g. the loop"],
    [
      "Show how many people are waiting in each room beside its name in the list of open rooms on the left",
      "Show how many people are waiting in each room beside its name in the list of…",
    ],
    ["修".repeat(100), `${"修".repeat(79)}…`],
  ])("comes from the first sentence of %j", async (request, title) => {
    const chunk = await startSmallChange(await idleProject(), { request, change: undefined });
    expect(chunk.title).toBe(title);
  });
});

describe("startNewTask", () => {
  it("clears the finished task but keeps the settings, log and chat, then waits for a request", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const config = await store.readConfig();
    await store.writeConfig({ ...config, budget: { ...config.budget, targetMax: 160 } });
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
    expect((await store.readConfig()).budget.targetMax).toBe(160);
    expect((await store.readChat()).turns).toHaveLength(1);
    expect((await store.readLog()).at(-1)).toMatchObject({ type: "transition", from: "DONE", to: "SPEC" });
  });

  it("keeps the finished task's request, designs and plan", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await store.writeText(HARNESS_FILES.lld, "# How it is built");
    await rm(store.path(HARNESS_FILES.request), { force: true });
    const [spec, plan] = [await store.readText(HARNESS_FILES.spec), await store.readPlan()];
    await store.writeCursor({ ...(await store.readCursor()), phase: "DONE", chunkId: null });

    await startNewTask(root, { now: () => new Date("2026-12-30T10:20:30Z") });

    const kept = (file: string) => readFile(store.path(`past-tasks/2026-12-30T10-20-30/${file}`), "utf8");
    expect(await kept("lld.md")).toBe("# How it is built");
    expect(await kept("spec.md")).toBe(spec);
    expect(JSON.parse(await kept("plan.json"))).toEqual(plan);
    await expect(kept("request.md")).rejects.toThrow("ENOENT");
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
    // The checkpoint keeps .env with its value hidden, never the secret itself.
    expect(git(root, "show", `${approvedSha}:.env`)).toBe("SECRET=<hidden>");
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

  it("rewrites an activity's step in place when its key reports again", () => {
    const builder = new ChatTurnBuilder({ type: "action", label: "Approve" }, new Date());
    builder.addActivity("check:1", "Running `npm test` (test)...");
    builder.addStep("step", "Building...");
    builder.addActivity("check:1", "`npm test` passed in 12s");
    builder.addActivity("model:2", "Waiting for the explainer (qwen3.8-max)...");

    expect(builder.finish("done").steps).toEqual([
      { kind: "step", text: "`npm test` passed in 12s" },
      { kind: "step", text: "Building..." },
      { kind: "step", text: "Waiting for the explainer (qwen3.8-max)..." },
    ]);
  });

  it("keeps notes as their own kind of step, and keeps them when older steps are dropped", () => {
    const builder = new ChatTurnBuilder({ type: "action", label: "Approve" }, new Date());
    builder.addActivity("note-1", "You changed 2 files, so I'm reviewing them.", "note");
    for (let i = 0; i < MAX_CHAT_STEPS; i++) builder.addStep("step", `step ${i}`);
    const { steps } = builder.finish("done");
    expect(steps).toHaveLength(MAX_CHAT_STEPS);
    expect(steps[0]).toEqual({ kind: "note", text: "You changed 2 files, so I'm reviewing them." });
    expect(steps[1]?.text).toBe("step 1");
  });

  it("caps the steps a turn keeps", () => {
    const builder = new ChatTurnBuilder({ type: "action", label: "Next" }, new Date());
    for (let i = 0; i < MAX_CHAT_STEPS + 5; i++) builder.addStep("step", `step ${i}`);
    const { steps } = builder.finish("done");
    expect(steps).toHaveLength(MAX_CHAT_STEPS);
    expect(steps[0]?.text).toBe("step 5");
  });

  it("numbers turns, keeps an offer open until new work folds it in, and keeps at most the last turns", async () => {
    const root = await idleProject();
    const offered = await recordChatTurn(root, turn({ route: "offer", offer: { request: "Big", status: "open" } }));
    expect(offered.id).toBe("t1");
    await recordChatTurn(root, turn({ trigger: { type: "action", label: "Approve" } }));
    // A question answered in between leaves the request waiting.
    await recordChatTurn(root, turn());
    const store = new HarnessStore(root);
    expect((await store.readChat()).turns[0]?.offer?.status).toBe("open");

    await recordChatTurn(
      root,
      turn({ route: "offer", offer: { request: foldRequests(["Big"], "More"), status: "open" } }),
    );
    const { turns } = await store.readChat();
    expect(turns.map((t) => t.id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(turns.map((t) => t.offer?.status)).toEqual(["folded", undefined, undefined, "open"]);
    expect(pendingRequests(turns)).toEqual(["Big", "More"]);

    await recordChatTurn(root, turn({ trigger: { type: "action", label: "Start a new task" }, startsOver: true }));
    expect((await store.readChat()).turns[3]?.offer?.status).toBe("dismissed");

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

  it("opens a taken offer again when the work started from it didn't get going", async () => {
    const root = await idleProject();
    const { id } = await recordChatTurn(root, turn({ route: "offer", offer: { request: "Big", status: "open" } }));
    await takeChatOffer(root, id, "plan");
    expect(pendingRequests((await new HarnessStore(root).readChat()).turns)).toEqual([]);
    await reopenChatOffer(root, id);
    expect(pendingRequests((await new HarnessStore(root).readChat()).turns)).toEqual(["Big"]);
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
    await expect(takeChatOffer(root, id, "split")).rejects.toThrow(/isn't open any more/);
    await expect(takeChatOffer(root, "t99", "split")).rejects.toThrow(LarkCodeError);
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

    expect(await takeChatOffer(root, id, "split")).toEqual({ request: "Build this page", attachments });
  });

  it("deletes secrets once every turn that used them has left the chat, never the chat files", async () => {
    const root = await idleProject();
    const [shared, onlyOld, logo] = await saveChatAttachments(root, [
      { name: "shared.key", data: Buffer.from("shared").toString("base64") },
      { name: "old.key", data: Buffer.from("old").toString("base64") },
      { name: "logo.png", data: PNG_BASE64 },
    ]);
    if (!shared || !onlyOld || !logo) throw new Error("expected three attachments");
    const message = (attachments: ChatAttachment[]) =>
      turn({ trigger: { type: "message", text: "see attached", mode: "code", attachments } });
    const dir = new HarnessStore(root).path(ATTACHMENTS_DIR);

    await recordChatTurn(root, message([shared, onlyOld, logo]));
    await recordChatTurn(root, message([shared]));
    for (let i = 0; i < MAX_CHAT_TURNS - 2; i++) await recordChatTurn(root, turn());
    expect(await readdir(dir)).toHaveLength(2);

    await recordChatTurn(root, turn());

    expect(await readdir(dir)).toEqual([shared.id]);
    expect(await listChatFiles(root)).toEqual(["logo.png"]);
  });
});

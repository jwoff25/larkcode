import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scriptedProvider } from "@larkcode/providers/testing";
import type { Role } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import {
  addApprovedRequests,
  bigRequests,
  changeBigRequest,
  draftBigRequest,
  type NewBigRequest,
  nextToDraft,
  saveBigRequest,
} from "./big-requests.js";
import { recordChatTurn, startNewTask } from "./chat.js";
import { initHarness } from "./init.js";
import { withAddition } from "./plan-addition.js";
import { planSession } from "./planning.js";
import { restartSession } from "./restart.js";
import { approve } from "./session.js";
import { ATTACHMENTS_DIR, type HarnessStore } from "./store.js";
import {
  deliveryModels,
  explanationReply,
  filesReply,
  item,
  justInTimeProject,
  LLD_DESIGN,
  OUTLINE,
  outlined,
  presentChunk,
  SUM_V1,
} from "./test-fixtures.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = process.env;

const PROFILES: NewBigRequest = {
  title: "Profile pages",
  request: "add public profile pages",
  attachments: [],
  suggested: "this-plan",
  place: null,
};
const HLD = {
  summary: "Everyone gets a public page.",
  changes: ["Names were private; they become public."],
  requirements: ["A visitor can open a profile."],
  decisions: ["Assumed: profiles are on for everyone."],
};
const addition = (before: string | null = null) => ({
  design: { ...LLD_DESIGN, overview: "A profile module.", diagrams: [] },
  chunks: [
    outlined("001", ["src/profile.mjs"], [item("profile", "src/profile.mjs")], { title: "Store profiles" }),
    outlined("002", ["src/page.mjs"], [item("page", "src/page.mjs")], { title: "Show a profile", dependsOn: ["001"] }),
  ],
  before,
});

/** A just-in-time project whose first of two chunks waits for a decision. */
async function onShow() {
  const project = await justInTimeProject(await tempDir());
  const models = deliveryModels([explanationReply("src/sum.mjs", 1, true)], [filesReply({ "src/sum.mjs": SUM_V1 })]);
  await presentChunk(project.root, { providerFor: models.providerFor, env });
  return project;
}

/** Drafts the next request with these replies, and returns what each model was asked. */
async function draft(root: string, { hld = HLD, chunks = addition() }: { hld?: unknown; chunks?: unknown } = {}) {
  const planner = scriptedProvider([JSON.stringify(hld)]);
  const chunker = scriptedProvider([JSON.stringify(chunks)]);
  const providerFor = (role: Role) => (role === "planner" ? planner.provider : chunker.provider);
  await draftBigRequest(root, { providerFor });
  const asked = (requests: typeof planner.requests) => requests[0]?.messages.map((m) => m.content).join("\n") ?? "";
  return { planner: asked(planner.requests), chunker: asked(chunker.requests) };
}

/** Saves a request for this plan, drafts it and has the user approve it. */
async function approved(root: string, chunks = addition()) {
  const { id } = await saveBigRequest(root, { ...PROFILES, place: "this-plan" });
  await draft(root, { chunks });
  await changeBigRequest(root, id, { type: "approve" });
}

const chunksOf = async (store: HarnessStore) => (await store.readPlan()).chunks.map(({ id, status }) => [id, status]);

describe("saving a big request", () => {
  it("keeps it until the user says where it goes, and lets them edit, move and remove it", async () => {
    const { root } = await onShow();
    const { id } = await saveBigRequest(root, { ...PROFILES, title: "" });
    expect(await bigRequests(root)).toMatchObject([{ id, title: PROFILES.request, state: "undecided" }]);
    expect(await nextToDraft(root)).toBeUndefined();

    await changeBigRequest(root, id, { type: "place", place: "next-plan" });
    await changeBigRequest(root, id, { type: "edit", title: "Profiles", request: "profiles with a photo" });
    expect(await bigRequests(root)).toMatchObject([
      { title: "Profiles", request: "profiles with a photo", state: "next-plan" },
    ]);

    await changeBigRequest(root, id, { type: "remove" });
    expect(await bigRequests(root)).toEqual([]);
    await expect(changeBigRequest(root, id, { type: "remove" })).rejects.toThrow("no longer waiting");
  });

  it("makes it the next plan when there is no plan it could join", async () => {
    const root = await tempDir();
    await makeRepoWithCommit(root);
    await initHarness(root);
    const { id, state } = await saveBigRequest(root, PROFILES);
    expect(state).toBe("next-plan");
    await expect(changeBigRequest(root, id, { type: "place", place: "this-plan" })).rejects.toThrow("no plan");
  });

  it("outlives the task it was asked in, as the next plan", async () => {
    const { root, store } = await onShow();
    await approved(root);
    await restartSession(root, "fresh");
    expect(await bigRequests(root)).toMatchObject([{ state: "next-plan", addition: null, isApproved: false }]);

    const other = await onShow();
    await saveBigRequest(other.root, PROFILES);
    await other.store.writeCursor({ ...(await other.store.readCursor()), phase: "DONE", chunkId: null });
    await startNewTask(other.root);
    expect(await bigRequests(other.root)).toMatchObject([{ state: "next-plan", place: "next-plan" }]);
    expect((await store.readCursor()).phase).toBe("SPEC");
  });

  it("keeps the files sent with it when their message leaves the chat", async () => {
    const { root, store } = await onShow();
    const file = (n: string) => ({ kind: "text" as const, id: `${n.repeat(64)}.txt`, name: `${n}.txt`, bytes: 1 });
    await mkdir(store.path(ATTACHMENTS_DIR), { recursive: true });
    for (const n of ["a", "b"]) await writeFile(store.path(join(ATTACHMENTS_DIR, file(n).id)), "x");
    const turn = {
      ts: "2027-01-01T00:00:00.000Z",
      trigger: {
        type: "message" as const,
        text: "profiles",
        mode: "code" as const,
        attachments: [file("a"), file("b")],
      },
      reasoning: "",
      steps: [],
      reply: [],
      outcome: "done" as const,
    };
    const { trigger: _trigger, ...rest } = turn;
    const later = { ...rest, trigger: { type: "action" as const, label: "Next chunk" } };
    await store.writeChat({
      ...(await store.readChat()),
      turns: [{ id: "t1", ...turn }, ...Array.from({ length: 199 }, (_, i) => ({ id: `t${i + 2}`, ...later }))],
    });
    await saveBigRequest(root, { ...PROFILES, attachments: [file("a")] });

    await recordChatTurn(root, later);

    await expect(readFile(store.path(join(ATTACHMENTS_DIR, file("a").id)), "utf8")).resolves.toBe("x");
    await expect(readFile(store.path(join(ATTACHMENTS_DIR, file("b").id)), "utf8")).rejects.toThrow("ENOENT");
  });
});

describe("adding a big request to the plan", () => {
  it("drafts only what changes, and adds nothing until the user approves it", async () => {
    const { root, store } = await onShow();
    const { id } = await saveBigRequest(root, { ...PROFILES, place: "this-plan" });
    const [plan, cursor, spec] = [await store.readPlan(), await store.readCursor(), await store.readText("spec.md")];

    const asked = await draft(root);

    expect(asked.planner).toContain("add public profile pages");
    expect(asked.chunker).toContain("A visitor can open a profile.");
    expect(asked.chunker).toContain("- 002 ");
    expect(await bigRequests(root)).toMatchObject([
      { id, state: "review", addition: { before: null, chunks: [{ id: "001" }, { id: "002" }] } },
    ]);
    expect(await addApprovedRequests(root)).toEqual([]);
    expect(await store.readPlan()).toEqual(plan);
    expect(await store.readCursor()).toEqual(cursor);
    expect(await store.readText("spec.md")).toBe(spec);
  });

  it("adds the approved chunks last, with the plan's next ids, and leaves the chunk on show as it is", async () => {
    const { root, store } = await onShow();
    const cursor = await store.readCursor();
    await approved(root);

    expect(await addApprovedRequests(root)).toMatchObject([{ title: "Profile pages", before: undefined }]);

    expect(await chunksOf(store)).toEqual([
      ["001", "presented"],
      ["002", "pending"],
      ["003", "pending"],
      ["004", "pending"],
    ]);
    expect((await store.readPlan()).chunks[3]?.dependsOn).toEqual(["003"]);
    expect(await store.readCursor()).toEqual(cursor);
    expect(await store.readText("spec.md")).toContain(
      "## Added: Profile pages\n\n> You asked: add public profile pages",
    );
    expect(await store.readLld()).toContain("A profile module.");
    expect(await bigRequests(root)).toEqual([]);
  });

  it("puts them before a pending chunk that needs them, but never before the chunk on show", async () => {
    const { root, store } = await onShow();
    await approved(root, addition("002"));
    await addApprovedRequests(root);
    expect((await chunksOf(store)).map(([id]) => id)).toEqual(["001", "003", "004", "002"]);

    const other = await onShow();
    await approved(other.root, addition("001"));
    await addApprovedRequests(other.root);
    expect((await chunksOf(other.store)).map(([id]) => id)).toEqual(["001", "002", "003", "004"]);
  });

  it("goes first when the chunk that needs them is next and isn't written yet", async () => {
    const { root, store } = await onShow();
    await approve(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    await approved(root, addition("002"));
    await addApprovedRequests(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "003" });
    expect(await chunksOf(store)).toContainEqual(["001", "approved"]);
  });

  it("goes on from a finished plan to the first new chunk", async () => {
    const { root, store } = await onShow();
    const { chunks } = await store.readPlan();
    await store.writePlan({ chunks: chunks.slice(0, 1) });
    await approve(root);
    expect((await store.readCursor()).phase).toBe("DONE");
    await approved(root);
    await addApprovedRequests(root);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "002" });
    expect(await chunksOf(store)).toContainEqual(["001", "approved"]);
  });

  it("drafts it again from the user's feedback", async () => {
    const { root } = await onShow();
    const { id } = await saveBigRequest(root, { ...PROFILES, place: "this-plan" });
    await draft(root);
    await changeBigRequest(root, id, { type: "revise", feedback: "no photos" });
    expect(await bigRequests(root)).toMatchObject([{ state: "drafting" }]);

    const asked = await draft(root, { hld: { ...HLD, summary: "Pages without photos." } });

    expect(asked.planner).toContain("no photos");
    expect(asked.planner).toContain("Everyone gets a public page.");
    expect(asked.chunker).toContain("no photos");
    const [request] = await bigRequests(root);
    expect(request).toMatchObject({ state: "review", feedback: null });
    expect(request?.addition?.hld).toContain("Pages without photos.");
  });

  it("keeps the request when the model fails, to try again", async () => {
    const { root } = await onShow();
    const { id } = await saveBigRequest(root, { ...PROFILES, place: "this-plan" });
    const down = scriptedProvider([]);
    await draftBigRequest(root, { providerFor: () => down.provider });
    const [failed] = await bigRequests(root);
    expect(failed).toMatchObject({ id, state: "failed", problem: expect.any(String) });
    expect(await nextToDraft(root)).toBeUndefined();
    await changeBigRequest(root, id, { type: "place", place: "this-plan" });
    expect(await nextToDraft(root)).toMatchObject({ id });
  });

  it("is drafted again for a plan that is written again", async () => {
    const { root } = await onShow();
    await approved(root);
    await restartSession(root, "plan");
    const chunker = scriptedProvider([JSON.stringify(OUTLINE)]);
    await planSession(root, { providerFor: () => chunker.provider, env, feedback: "start from sums", fresh: true });
    expect(await bigRequests(root)).toMatchObject([{ state: "drafting", addition: null, isApproved: false }]);
  });
});

describe("withAddition", () => {
  it("goes before the decisions log, and only once", () => {
    const spec = "# Sums\n\nText.\n\n## Decisions log\n- One\n";
    const added = withAddition(spec, "Profiles", "New.");
    expect(added).toBe("# Sums\n\nText.\n\n## Added: Profiles\n\nNew.\n\n## Decisions log\n- One\n");
    expect(withAddition(added, "Profiles", "New.")).toBe(added);
  });
});

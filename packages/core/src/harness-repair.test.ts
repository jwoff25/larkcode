import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultConfig } from "@larkcode/schema";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import { checkHarness } from "./harness-health.js";
import { findRestorePoint, recoverHarness, repairHarness, resetHarness, restoreHarness } from "./harness-repair.js";
import { projectStateDir } from "./state-dir.js";
import { CHAT_FILES_DIR, HARNESS_FILES, HarnessStore } from "./store.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk } from "./test-fixtures.js";
import { git, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const now = () => new Date("2026-12-17T08:00:00.000Z");
const read = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** A project with chunk 001 presented and waiting for the user's decision. */
async function presentedProject(): Promise<{ root: string; store: HarnessStore }> {
  const project = await deliveringProject(await tempDir());
  await presentChunk(project.root, { ...deliveryModels(EXPLANATIONS), env });
  return project;
}

/** Leaves the session as an app closed while it reviewed the user's edits did: at RECONCILE with no review. */
async function stopInReview(store: HarnessStore): Promise<void> {
  const cursor = await store.readCursor();
  await store.writeCursor({ ...cursor, phase: "RECONCILE" });
}

describe("checkHarness", () => {
  it("finds nothing wrong with a sound session", async () => {
    const { root } = await presentedProject();
    expect(await checkHarness(root)).toEqual([]);
  });

  it("finds a session stopped while it reviewed the user's edits", async () => {
    const { root, store } = await presentedProject();
    await stopInReview(store);

    expect(await checkHarness(root)).toEqual([
      {
        file: "chunks/001/review.json",
        message: "is missing: LarkCode stopped while it reviewed your edits",
        repair: "back-to-decision",
      },
    ]);
  });

  it("names each broken file and how it is fixed", async () => {
    const { root, store } = await presentedProject();
    await writeFile(store.path(HARNESS_FILES.chat), '{"turns": [');
    await writeFile(store.path(HARNESS_FILES.plan), "{}");
    await writeFile(store.path("chunks/001/quiz.json"), "[]");
    await writeFile(store.path(HARNESS_FILES.skills), '{"active": ["Not A Name"]}');
    const log = await store.readText(HARNESS_FILES.log);
    await writeFile(store.path(HARNESS_FILES.log), `not json\n${log}`);

    const problems = await checkHarness(root);

    expect(problems.map(({ file, repair }) => ({ file, repair }))).toEqual([
      { file: "plan.json", repair: "restore" },
      { file: "chat.json", repair: "remove" },
      { file: "skills.json", repair: "remove" },
      { file: "log.jsonl", repair: "drop-bad-lines" },
      { file: "chunks/001/quiz.json", repair: "remove" },
    ]);
    expect(problems[3]?.message).toMatch(/^line 1 is invalid: /);
  });

  it("finds a cursor that points at a chunk the plan doesn't have", async () => {
    const { root, store } = await presentedProject();
    await store.writeCursor({ ...(await store.readCursor()), chunkId: "009" });

    expect(await checkHarness(root)).toEqual([
      { file: "cursor.json", message: "points at chunk 009, which isn't in plan.json", repair: "restore" },
    ]);
  });
});

describe("repairHarness", () => {
  it("takes a session stopped in review back to the chunk's decision, after backing it up", async () => {
    const { root, store } = await presentedProject();
    await stopInReview(store);

    const result = await repairHarness(root, { now });

    expect(result.backup).toEqual({
      kind: "checkpoint",
      location: "refs/larkcode/checkpoints/before-repair-20261217T080000Z",
    });
    expect(result.remaining).toEqual([]);
    expect(await store.readCursor()).toMatchObject({ phase: "AWAIT_DECISION", chunkId: "001" });
    expect((await store.readLog()).at(-1)).toEqual({
      ts: "2026-12-17T08:00:00.000Z",
      type: "transition",
      from: "RECONCILE",
      to: "AWAIT_DECISION",
      chunkId: "001",
    });
    expect(git(root, "show", `${result.backup?.location}:.harness/cursor.json`)).toContain('"RECONCILE"');
  });

  it("starts broken side files again and keeps the good lines of the log", async () => {
    const { root, store } = await presentedProject();
    const events = await store.readLog();
    await writeFile(store.path(HARNESS_FILES.chat), '{"turns": [');
    await writeFile(store.path(HARNESS_FILES.log), `${await store.readText(HARNESS_FILES.log)}{"bogus":1}\n`);

    const result = await repairHarness(root, { now });

    expect(result.fixed.map((problem) => problem.file)).toEqual(["chat.json", "log.jsonl"]);
    expect(await store.readChat()).toMatchObject({ turns: [] });
    expect(await store.readLog()).toEqual(events);
    expect(await checkHarness(root)).toEqual([]);
  });

  it("leaves what it can't fix, and changes nothing when nothing can be fixed", async () => {
    const { root, store } = await presentedProject();
    await writeFile(store.path(HARNESS_FILES.config), "{");

    const result = await repairHarness(root, { now });

    expect(result).toMatchObject({ backup: undefined, fixed: [], remaining: [{ file: "config.json" }] });
    expect(git(root, "for-each-ref", "refs/larkcode/checkpoints/before-repair-20261217T080000Z")).toBe("");
  });

  it("backs up to a folder beside the state folder when the project isn't a git repository", async () => {
    const root = await tempDir();
    const store = new HarnessStore(root);
    await store.writeConfig(defaultConfig("learn"));
    await store.writePlan({ chunks: [] });
    await store.writeCursor({ chunkId: null, phase: "SPEC", approvedSha: null, attempt: 0 });
    await writeFile(store.path(HARNESS_FILES.marginNotes), "nope");

    const result = await repairHarness(root, { now });

    const folder = `${projectStateDir(root)}-backup-20261217T080000Z`;
    expect(result.backup).toEqual({ kind: "folder", location: folder });
    expect(await read(folder, HARNESS_FILES.marginNotes)).toBe("nope");
    expect(await exists(store.path(HARNESS_FILES.marginNotes))).toBe(false);
  });
});

describe("restoring the state from a checkpoint", () => {
  it("restores the newest sound checkpoint and leaves the project's code alone", async () => {
    const { root, store } = await presentedProject();
    const code = await read(root, "src/sum.mjs");
    await writeFile(join(root, "src", "sum.mjs"), `// mine\n${code}`);
    await writeFile(store.path(HARNESS_FILES.plan), "");
    // Sent after the checkpoint, so only the folder has it.
    await mkdir(store.path(CHAT_FILES_DIR), { recursive: true });
    await writeFile(join(store.path(CHAT_FILES_DIR), "logo.png"), "a picture");

    const point = await findRestorePoint(root);
    const { backup, restored } = await restoreHarness(root, { now });

    expect(point?.ref).toBe("refs/larkcode/checkpoints/chunk-001-base");
    expect(restored).toEqual(point);
    expect(backup.location).toBe("refs/larkcode/checkpoints/before-restore-20261217T080000Z");
    expect(await checkHarness(root)).toEqual([]);
    expect(await store.readCursor()).toMatchObject({ phase: "GENERATE_CHUNK", chunkId: "001" });
    expect(await read(root, "src/sum.mjs")).toBe(`// mine\n${code}`);
    expect(await read(store.path(CHAT_FILES_DIR), "logo.png")).toBe("a picture");
    // The backup holds the broken file, and is never offered as a restore point itself.
    expect(git(root, "show", `${backup.location}:.harness/plan.json`)).toBe("");
    expect((await findRestorePoint(root))?.ref).not.toMatch(/before-/);
  });

  it("refuses when no checkpoint has sound files", async () => {
    const root = await tempDir();
    git(root, "init", "--quiet");
    const store = new HarnessStore(root);
    await mkdir(store.dir, { recursive: true });
    await writeFile(store.path(HARNESS_FILES.cursor), "{");

    expect(await findRestorePoint(root)).toBeUndefined();
    await expect(restoreHarness(root, { now })).rejects.toThrow(LarkCodeError);
  });
});

describe("starting fresh", () => {
  it("removes the state after backing it up, so the project is set up again", async () => {
    const { root, store } = await presentedProject();
    await writeFile(store.path(HARNESS_FILES.cursor), "{");

    const backup = await resetHarness(root, { now });

    expect(await store.exists()).toBe(false);
    expect(backup.location).toBe("refs/larkcode/checkpoints/before-start-fresh-20261217T080000Z");
    expect(git(root, "show", `${backup.location}:.harness/cursor.json`)).toBe("{");
    expect(await exists(join(root, "src", "sum.mjs"))).toBe(true);
  });
});

describe("recoverHarness", () => {
  it("says what it repaired, what to do next and where the old files are", async () => {
    const { root, store } = await presentedProject();
    await stopInReview(store);

    const notices = await recoverHarness(root, "repair", { now });

    expect(notices).toEqual([
      "Repaired chunks/001/review.json.",
      expect.stringMatching(/^LarkCode had stopped while it reviewed your edits.*approve it again/),
      expect.stringContaining("refs/larkcode/checkpoints/before-repair-20261217T080000Z"),
    ]);
  });

  it("says when nothing needed repairing", async () => {
    const { root } = await presentedProject();
    expect(await recoverHarness(root, "repair", { now })).toEqual([
      "LarkCode's files are fine; nothing needed repairing.",
    ]);
  });
});

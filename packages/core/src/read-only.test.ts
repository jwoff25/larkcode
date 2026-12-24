import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startNewTask, startSmallChange, startSplitChange } from "./chat.js";
import { nextChunk } from "./delivery.js";
import { initHarness } from "./init.js";
import { checkManualTests, skipManualTests, startManualTests } from "./manual-tests.js";
import { planSession } from "./planning.js";
import { writeProjectFile } from "./project-files.js";
import { skipQuiz, startQuiz, submitQuiz } from "./quiz.js";
import { isReadOnly, ReadOnlyModeError, setChatMode } from "./read-only.js";
import { answerReviewItem, decideReviewItem } from "./reconcile.js";
import { reexplainChunk } from "./reexplain.js";
import { reject } from "./reject.js";
import { replan } from "./replan.js";
import { back } from "./rewind.js";
import { approve } from "./session.js";
import { writeSpec } from "./spec.js";
import { HarnessStore } from "./store.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";
import { checkWrite } from "./write-guard.js";

const tempDir = useTempDirs();

/** Every file under `dir` with its contents, to show that nothing changed. */
async function snapshotDir(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files: Record<string, string> = {};
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (path.includes(`${join(dir, ".git")}`)) continue;
    files[path] = await readFile(path, "utf8");
  }
  return files;
}

const noModels = () => {
  throw new Error("explain mode must not call a model to change anything");
};

describe("explain mode is read-only", () => {
  it("is saved in chat.json and switched back and forth", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    expect(await isReadOnly(store)).toBe(false);
    await setChatMode(store, "explain");
    expect(await isReadOnly(store)).toBe(true);
    expect((await store.readChat()).mode).toBe("explain");
    await setChatMode(new HarnessStore(root), "plan");
    expect(await isReadOnly(store)).toBe(false);
  });

  it("refuses every session step and project write, and changes no file", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env: process.env });
    await setChatMode(store, "explain");
    const before = await snapshotDir(root);
    const models = { providerFor: noModels, env: process.env };

    const attempts: Array<[string, () => Promise<unknown>]> = [
      ["approve", () => approve(root)],
      ["reject", () => reject(root, { discardEdits: true })],
      ["back", () => back(root, { discardEdits: true })],
      ["next", () => nextChunk(root, models)],
      ["plan", () => planSession(root, models)],
      ["replan", () => replan(root, models)],
      ["spec", () => writeSpec(root, { kind: "request", request: "x" }, { providerFor: noModels })],
      ["split change", () => startSplitChange(root, "x", models)],
      ["small change", () => startSmallChange(root, { request: "x", change: undefined })],
      ["new task", () => startNewTask(root)],
      ["start quiz", () => startQuiz(root, { providerFor: noModels })],
      ["submit quiz", () => submitQuiz(root, ["a"])],
      ["skip quiz", () => skipQuiz(root)],
      ["manual tests", () => startManualTests(root, { providerFor: noModels })],
      ["check tests", () => checkManualTests(root, { numbers: [1], checked: true })],
      ["skip tests", () => skipManualTests(root)],
      ["reexplain", () => reexplainChunk(root, { providerFor: noModels })],
      ["decide item", () => decideReviewItem(root, 1, "accept")],
      ["answer item", () => answerReviewItem(root, 1, "bug", models)],
      ["write file", () => writeProjectFile(root, "src/new.mjs", "x")],
      ["init --force", () => initHarness(root, { force: true })],
    ];
    for (const [name, attempt] of attempts) {
      await expect(attempt(), name).rejects.toBeInstanceOf(ReadOnlyModeError);
    }
    expect(await snapshotDir(root)).toEqual(before);
  });

  it("denies an agent's edits to any file in the project, its own state included", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await presentChunk(root, { providerFor, env: process.env });
    // The chunk's own file may be edited in code mode...
    expect(await checkWrite(root, { path: join(root, "src/sum.mjs") })).toEqual({ allowed: true });

    await setChatMode(store, "explain");
    for (const path of ["src/sum.mjs", ".harness/conventions.md", "README.md"]) {
      const decision = await checkWrite(root, { path: join(root, path) });
      expect(decision.allowed, path).toBe(false);
      expect(!decision.allowed && decision.reason).toContain("Explain mode is read-only");
    }
    // ...but outside the project LarkCode has no say.
    expect(await checkWrite(root, { path: join(await tempDir(), "elsewhere.txt") })).toEqual({ allowed: true });
  });

  it("lets the session carry on once the user leaves explain mode", async () => {
    const { root, store } = await deliveringProject(await tempDir());
    await setChatMode(store, "explain");
    await expect(nextChunk(root, { providerFor: noModels, env: process.env })).rejects.toBeInstanceOf(
      ReadOnlyModeError,
    );
    await setChatMode(store, "code");
    const { providerFor } = deliveryModels(EXPLANATIONS);
    await expect(presentChunk(root, { providerFor, env: process.env })).resolves.toMatchObject({ isNew: true });
  });
});

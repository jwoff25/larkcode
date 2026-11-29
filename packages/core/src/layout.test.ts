import { describe, expect, it } from "vitest";
import { isSecretEnvName, scrubEnv } from "./checks.js";
import { StepwiseError } from "./errors.js";
import { initHarness } from "./init.js";
import { readLayout, saveLayout } from "./layout.js";
import { HarnessStore } from "./store.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("project layout", () => {
  it("defaults to the preset that matches the mode", async () => {
    const learner = await makeRepoWithCommit(await tempDir());
    await initHarness(learner, { mode: "learn" });
    expect(await readLayout(learner)).toEqual({ preset: "learner" });

    const pro = await makeRepoWithCommit(await tempDir());
    await initHarness(pro, { mode: "pro" });
    expect(await readLayout(pro)).toEqual({ preset: "pro" });
  });

  it("saves a preset or an arrangement to config.json and keeps the rest of the config", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await initHarness(root, { mode: "learn" });
    const before = await new HarnessStore(root).readConfig();

    await saveLayout(root, { preset: "minimal" });
    expect(await readLayout(root)).toEqual({ preset: "minimal" });

    const dock = { grid: { root: {} }, panels: { changes: {} } };
    await saveLayout(root, { preset: "custom", dock });
    const after = await new HarnessStore(root).readConfig();
    expect(after).toEqual({ ...before, layout: { preset: "custom", dock } });
  });

  it("refuses a folder without .harness/", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await expect(saveLayout(root, { preset: "pro" })).rejects.toThrow(StepwiseError);
  });
});

describe("isSecretEnvName", () => {
  it("matches what scrubEnv removes", () => {
    for (const name of ["ANTHROPIC_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GH_TOKEN", "MY_SECRET"]) {
      expect(isSecretEnvName(name)).toBe(true);
      expect(scrubEnv({ [name]: "x" })).toEqual({});
    }
    expect(isSecretEnvName("PATH")).toBe(false);
  });
});

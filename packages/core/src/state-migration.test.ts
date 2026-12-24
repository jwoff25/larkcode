import { access, cp, mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkHarness } from "./harness-health.js";
import { initHarness } from "./init.js";
import { approve } from "./session.js";
import { projectStateDir, projectsDir } from "./state-dir.js";
import { openProjectState } from "./state-migration.js";
import { HarnessStore } from "./store.js";
import { deliveringProject, deliveryModels, EXPLANATIONS, presentChunk } from "./test-fixtures.js";
import { useTempDirs } from "./test-utils.js";
import { checkWrite, findHarnessRoot } from "./write-guard.js";

const tempDir = useTempDirs();
const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-secret" };
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Puts a project's state back where older versions kept it: in `.harness/` in the project. */
async function asOlderVersion(root: string): Promise<string> {
  const legacy = join(root, ".harness");
  await rename(projectStateDir(root), legacy);
  return legacy;
}

describe("projectStateDir", () => {
  it("is outside the project, named after it, and different for each project", async () => {
    const [root, other] = await Promise.all([tempDir(), tempDir()]);
    const [a, b] = [join(root, "My App!"), join(other, "My App!")];

    expect(dirname(projectStateDir(a))).toBe(projectsDir());
    expect(basename(projectStateDir(a))).toMatch(/^My-App-[0-9a-f]{16}$/);
    expect(projectStateDir(a)).not.toBe(projectStateDir(b));
    expect(basename(projectStateDir(join(root, "日本")))).toMatch(/^project-[0-9a-f]{16}$/);
  });

  it("is the same through a link to the project", async () => {
    const root = await tempDir();
    const link = join(await tempDir(), "link");
    await symlink(root, link, "junction");

    expect(projectStateDir(link)).toBe(projectStateDir(root));
  });
});

describe("openProjectState", () => {
  it("moves a session in the middle of a chunk out of the project, and it carries on", async () => {
    const { root } = await deliveringProject(await tempDir());
    await presentChunk(root, { ...deliveryModels(EXPLANATIONS), env });
    const legacy = await asOlderVersion(root);
    const before = await readFile(join(legacy, "cursor.json"), "utf8");
    // Pictures are kept byte for byte.
    await mkdir(join(legacy, "attachments"));
    await writeFile(join(legacy, "attachments", "a.png"), Buffer.from([0x89, 0x50, 0, 0xff]));

    const notices = await openProjectState(root);

    const store = new HarnessStore(root);
    expect(notices).toEqual([
      `Moved LarkCode's files for this project out of .harness/ in the project, to ${store.dir}.`,
    ]);
    expect(await exists(legacy)).toBe(false);
    expect(await store.readText("cursor.json")).toBe(before);
    expect(await readFile(store.path("attachments/a.png"))).toEqual(Buffer.from([0x89, 0x50, 0, 0xff]));
    expect(await checkHarness(root)).toEqual([]);
    expect(await approve(root)).toMatchObject({ approved: "chunk", hasEdits: false });
    expect(await openProjectState(root)).toEqual([]);
    expect((await readdir(projectsDir())).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("keeps both when the project already has newer state, using the newer", async () => {
    const root = await tempDir();
    await initHarness(root);
    await cp(projectStateDir(root), join(root, ".harness"), { recursive: true });
    await writeFile(join(root, ".harness", "spec.md"), "# Older\n");

    const [notice] = await openProjectState(root);

    expect(await exists(join(root, ".harness"))).toBe(false);
    expect(await new HarnessStore(root).readText("spec.md")).not.toBe("# Older\n");
    const aside = /is now (.+)\.$/.exec(notice ?? "")?.[1] ?? "";
    expect(await readFile(join(aside, "spec.md"), "utf8")).toBe("# Older\n");
  });

  it("only deletes the old folder when an earlier move was cut short after the copy", async () => {
    const root = await tempDir();
    await initHarness(root);
    await cp(projectStateDir(root), join(root, ".harness"), { recursive: true });

    expect(await openProjectState(root)).toEqual([]);
    expect(await exists(join(root, ".harness"))).toBe(false);
  });

  it("moves old backups too, and leaves a .harness that isn't LarkCode's alone", async () => {
    const root = await tempDir();
    await initHarness(root);
    await mkdir(join(root, ".harness-backup-20261217T080000Z"));
    await writeFile(join(root, ".harness-backup-20261217T080000Z", "chat.json"), "{}");
    await mkdir(join(root, ".harness"));
    await writeFile(join(root, ".harness", "notes.txt"), "mine");

    await openProjectState(root);

    expect(await readFile(`${projectStateDir(root)}-backup-20261217T080000Z/chat.json`, "utf8")).toBe("{}");
    expect((await readdir(root)).filter((name) => name.startsWith(".harness"))).toEqual([".harness"]);
    expect(await readFile(join(root, ".harness", "notes.txt"), "utf8")).toBe("mine");
  });

  it("finds the session again when the project's folder was renamed, but not for a copy", async () => {
    const parent = await tempDir();
    const [old, renamed, copy] = [join(parent, "old"), join(parent, "renamed"), join(parent, "copy")];
    await initHarness(old, { mode: "pro" });
    await cp(old, copy, { recursive: true });

    expect(await openProjectState(copy)).toEqual([]);
    expect(await new HarnessStore(copy).exists()).toBe(false);

    await rename(old, renamed);
    expect(await openProjectState(renamed)).toEqual([expect.stringContaining("LarkCode carried its session over")]);
    expect(await new HarnessStore(renamed).readConfig()).toMatchObject({ mode: "pro" });
    expect(await exists(projectStateDir(old))).toBe(false);
  });

  it("does nothing in a folder that isn't a project, or doesn't exist", async () => {
    const root = await tempDir();
    expect(await openProjectState(root)).toEqual([]);
    expect(await openProjectState(join(root, "missing"))).toEqual([]);
    expect(await new HarnessStore(root).exists()).toBe(false);
  });
});

describe("the write guard", () => {
  it("moves an older project's state, and knows whose state folder a file is in", async () => {
    const { root } = await deliveringProject(await tempDir());
    await asOlderVersion(root);

    expect(await findHarnessRoot(join(root, "src"))).toBe(root);
    expect(await exists(join(root, ".harness"))).toBe(false);

    const plan = join(projectStateDir(root), "plan.json");
    const owner = await findHarnessRoot(dirname(plan));
    expect(owner && projectStateDir(owner)).toBe(projectStateDir(root));
    expect(await checkWrite(owner ?? "", { path: plan, content: "{}" })).toMatchObject({ allowed: false });
  });
});

import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentProjectsStore } from "./recent-projects.js";
import { createWindowSession, type WindowSession } from "./window-session.js";

const dirs: string[] = [];
const sessions: WindowSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-window-"));
  dirs.push(dir);
  return dir;
}

async function windowSession(chooseFolder: () => Promise<string | undefined> = async () => undefined) {
  const setTitle = vi.fn();
  const recents = new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
  const session = createWindowSession({
    notify: vi.fn(),
    env: {},
    recents,
    chooseFolder,
    setTitle,
    now: () => new Date("2026-11-29T10:00:00.000Z"),
  });
  sessions.push(session);
  return { handlers: session.handlers, setTitle, recents };
}

describe("a window's session", () => {
  it("needs a project before any session method", async () => {
    const { handlers } = await windowSession();

    await expect(handlers["session.getView"]({})).rejects.toThrow("Open a project first.");
  });

  it("opens a folder, names the window after it and remembers it", async () => {
    const project = await tempDir();
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    const { handlers, setTitle } = await windowSession();

    const view = await handlers["app.openProject"]({ path: project });

    expect(view).toMatchObject({ projectRoot: project, harness: null });
    expect(setTitle).toHaveBeenCalledWith(`${view.projectName} — LarkCode`);
    expect(await handlers["app.listRecentProjects"]({})).toEqual([
      { path: project, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
    ]);
    await expect(handlers["session.getView"]({})).resolves.toEqual(view);
  });

  it("opens the folder chosen in the picker, or nothing when the picker is cancelled", async () => {
    const project = await tempDir();
    let choice: string | undefined;
    const { handlers } = await windowSession(async () => choice);

    await expect(handlers["app.chooseProject"]({})).resolves.toBeNull();
    choice = project;
    await expect(handlers["app.chooseProject"]({})).resolves.toMatchObject({ projectRoot: project });
  });

  it("refuses a path that is missing or not a folder", async () => {
    const dir = await tempDir();
    const file = join(dir, "notes.txt");
    await writeFile(file, "hi");
    const { handlers } = await windowSession();

    await expect(handlers["app.openProject"]({ path: join(dir, "missing") })).rejects.toThrow("doesn't exist");
    await expect(handlers["app.openProject"]({ path: file })).rejects.toThrow("is a file, not a folder");
  });
});

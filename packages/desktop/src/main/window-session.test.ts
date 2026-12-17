import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserKeyStore } from "@larkcode/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyStore } from "./api-key-store.js";
import { fakeSpawn } from "./fake-pty.js";
import { OpenProjects } from "./open-projects.js";
import { RecentProjectsStore } from "./recent-projects.js";
import { createWindowSession, type WindowSession } from "./window-session.js";

const dirs: string[] = [];
const sessions: WindowSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-window-"));
  dirs.push(dir);
  return dir;
}

const unavailableCipher = {
  isAvailable: () => false,
  encrypt: () => Buffer.alloc(0),
  decrypt: () => "",
};

async function windowSession(
  chooseFolder: () => Promise<string | undefined> = async () => undefined,
  shared: { recents?: RecentProjectsStore; openProjects?: OpenProjects } = {},
) {
  const setTitle = vi.fn();
  const notify = vi.fn();
  const pty = fakeSpawn();
  const recents = shared.recents ?? new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
  const session = createWindowSession({
    notify,
    env: { SHELL: "/bin/zsh" },
    apiKeys: new ApiKeyStore(join(await tempDir(), "keys.json"), unavailableCipher, vi.fn()),
    cliKeys: new UserKeyStore(join(await tempDir(), "cli-keys.json")),
    recents,
    openProjects: shared.openProjects ?? new OpenProjects(),
    chooseFolder,
    layoutDialogs: { chooseSavePath: async () => undefined, chooseOpenPath: async () => undefined },
    setTitle,
    now: () => new Date("2026-11-29T10:00:00.000Z"),
    trustFile: join(await tempDir(), "trusted-endpoints.json"),
    spawnPty: pty.spawn,
    platform: "linux",
  });
  sessions.push(session);
  return {
    handlers: session.handlers,
    setTitle,
    recents,
    notify,
    shells: pty.started,
    dispose: () => session.dispose(),
  };
}

/** A window session in which `path` was opened before, so the page may reopen it from the recent list. */
async function windowSessionWithRecent(path: string) {
  const window = await windowSession();
  await window.recents.add(path, new Date("2026-11-28T10:00:00.000Z"));
  return window;
}

describe("a window's session", () => {
  it("needs a project before any session method", async () => {
    const { handlers } = await windowSession();

    await expect(handlers["session.getView"]({})).rejects.toThrow("Open a project first.");
  });

  it("opens a folder, names the window after it and remembers it", async () => {
    const project = await tempDir();
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    const { handlers, setTitle } = await windowSessionWithRecent(project);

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
    const { handlers, recents } = await windowSession();
    await recents.add(join(dir, "missing"), new Date());
    await recents.add(file, new Date());

    await expect(handlers["app.openProject"]({ path: join(dir, "missing") })).rejects.toThrow("doesn't exist");
    await expect(handlers["app.openProject"]({ path: file })).rejects.toThrow("is a file, not a folder");
  });

  it("only lets the page open a folder from the recent list; others go through the picker", async () => {
    const project = await tempDir();
    const { handlers } = await windowSession();

    await expect(handlers["app.openProject"]({ path: project })).rejects.toThrow("only opens projects you chose");
    await expect(handlers["session.getView"]({})).rejects.toThrow("Open a project first.");
  });

  it("refuses a project already open in another window until that window closes", async () => {
    const project = await tempDir();
    const openProjects = new OpenProjects();
    const recents = new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
    await recents.add(project, new Date());
    const first = await windowSession(undefined, { recents, openProjects });
    const second = await windowSession(async () => project, { recents, openProjects });
    await first.handlers["app.openProject"]({ path: project });

    await expect(second.handlers["app.openProject"]({ path: project })).rejects.toThrow(
      "already open in another LarkCode window",
    );
    await expect(second.handlers["app.chooseProject"]({})).rejects.toThrow("already open in another LarkCode window");

    first.dispose();
    await expect(second.handlers["app.openProject"]({ path: project })).resolves.toMatchObject({
      projectRoot: project,
    });
  });

  it("gives a project back when the window opens a different one", async () => {
    const [a, b] = [await tempDir(), await tempDir()];
    const openProjects = new OpenProjects();
    const recents = new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
    await recents.add(a, new Date());
    await recents.add(b, new Date());
    const first = await windowSession(undefined, { recents, openProjects });
    const second = await windowSession(undefined, { recents, openProjects });

    await first.handlers["app.openProject"]({ path: a });
    await first.handlers["app.openProject"]({ path: b });

    await expect(second.handlers["app.openProject"]({ path: a })).resolves.toMatchObject({ projectRoot: a });
    await expect(second.handlers["app.openProject"]({ path: b })).rejects.toThrow("already open");
  });

  it("needs a project before it starts a terminal", async () => {
    const { handlers, shells } = await windowSession();

    await expect(handlers["terminal.open"]({ cols: 80, rows: 24 })).rejects.toThrow("Open a project first.");
    await expect(handlers["terminal.list"]({})).resolves.toEqual([]);
    expect(shells).toHaveLength(0);
  });

  it("starts the terminal in the project folder and types into it", async () => {
    const project = await tempDir();
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    const { handlers, shells } = await windowSessionWithRecent(project);
    await handlers["app.openProject"]({ path: project });

    expect(await handlers["terminal.list"]({})).toEqual([]);
    const { terminalId, cwd } = await handlers["terminal.open"]({ cols: 80, rows: 24 });
    const second = await handlers["terminal.open"]({ cols: 80, rows: 24 });
    await handlers["terminal.write"]({ terminalId, data: "git status\r" });
    await handlers["terminal.resize"]({ terminalId, cols: 100, rows: 30 });

    expect(cwd).toBe(project);
    expect(shells[0]?.options.cwd).toBe(project);
    expect(await handlers["terminal.list"]({})).toEqual([
      { terminalId, shell: shells[0]?.file },
      { terminalId: second.terminalId, shell: shells[1]?.file },
    ]);
    expect(shells[0]?.written).toEqual(["git status\r"]);
    expect(shells[0]?.sizes).toEqual([{ cols: 100, rows: 30 }]);
  });

  it("ends the terminal when the window opens another project or closes", async () => {
    const first = await tempDir();
    const second = await tempDir();
    const window = await windowSessionWithRecent(first);
    await window.recents.add(second, new Date("2026-11-28T11:00:00.000Z"));
    await window.handlers["app.openProject"]({ path: first });
    const { terminalId } = await window.handlers["terminal.open"]({ cols: 80, rows: 24 });

    await window.handlers["app.openProject"]({ path: second });
    await window.handlers["terminal.open"]({ cols: 80, rows: 24 });
    window.dispose();

    expect(window.shells.map((shell) => shell.isKilled)).toEqual([true, true]);
    expect(window.shells[1]?.options.cwd).toBe(second);
    expect(window.notify).toHaveBeenCalledWith("terminal.exit", { terminalId, exitCode: -1 });
    await expect(window.handlers["terminal.write"]({ terminalId, data: "ls\r" })).rejects.toThrow(
      "That terminal has ended.",
    );
  });
});

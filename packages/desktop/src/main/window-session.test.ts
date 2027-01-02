import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatGptAccount, HarnessStore, initHarness, UserKeyStore } from "@larkcode/core";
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
  const focusWindow = vi.fn();
  const openInNewWindow = vi.fn();
  const pty = fakeSpawn();
  const recents = shared.recents ?? new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
  const session = createWindowSession({
    language: {
      view: () => ({ setting: null, language: "en" }),
      choose: async (setting) => ({ setting, language: setting ?? "en" }),
    },
    notify,
    env: { SHELL: "/bin/zsh" },
    apiKeys: new ApiKeyStore(join(await tempDir(), "keys.json"), unavailableCipher, vi.fn()),
    cliKeys: new UserKeyStore(join(await tempDir(), "cli-keys.json")),
    chatGpt: new ChatGptAccount(join(await tempDir(), "chatgpt.json")),
    openExternal: async () => {},
    recents,
    openProjects: shared.openProjects ?? new OpenProjects(),
    chooseFolder,
    layoutDialogs: { chooseSavePath: async () => undefined, chooseOpenPath: async () => undefined },
    setTitle,
    focusWindow,
    openInNewWindow,
    now: () => new Date("2026-11-29T10:00:00.000Z"),
    trustFile: join(await tempDir(), "trusted-endpoints.json"),
    spawnPty: pty.spawn,
    platform: "linux",
  });
  sessions.push(session);
  return {
    handlers: session.handlers,
    open: session.open,
    focusWindow,
    openInNewWindow,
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
    if (!view) throw new Error("The project should open in this window.");

    expect(view).toMatchObject({ projectRoot: project, harness: null });
    expect(setTitle).toHaveBeenCalledWith(`${view.projectName} — LarkCode`);
    expect(await handlers["app.listRecentProjects"]({})).toEqual([
      { path: project, name: view.projectName, openedAt: "2026-11-29T10:00:00.000Z" },
    ]);
    await expect(handlers["session.getView"]({})).resolves.toEqual(view);
  });

  it("moves the state an older version kept in the project out of it, and says so", async () => {
    const project = await tempDir();
    await initHarness(project, { mode: "pro" });
    const store = new HarnessStore(project);
    await cp(store.dir, join(project, ".harness"), { recursive: true });
    await rm(store.dir, { recursive: true, force: true });
    const { handlers, notify } = await windowSessionWithRecent(project);

    const view = await handlers["app.openProject"]({ path: project });

    expect(view?.harness).toMatchObject({ phase: "SPEC", mode: "pro" });
    expect(await readdir(project)).not.toContain(".harness");
    expect(await store.exists()).toBe(true);
    expect(notify).toHaveBeenCalledWith("session.progress", {
      message: expect.stringContaining("out of .harness/ in the project"),
    });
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

  it("tells the page which project the window has, so a window opened with one shows it", async () => {
    const project = await tempDir();
    const window = await windowSession();
    await expect(window.handlers["app.currentProject"]({})).resolves.toBeNull();

    const view = await window.open(project);

    expect(view).toMatchObject({ projectRoot: project });
    await expect(window.handlers["app.currentProject"]({})).resolves.toEqual(view);
    expect(await window.handlers["app.listRecentProjects"]({})).toMatchObject([{ path: project }]);
  });

  it("waits for the project the host is opening before telling the page", async () => {
    const project = await tempDir();
    const window = await windowSession();

    const opening = window.open(project);
    const current = window.handlers["app.currentProject"]({});

    await expect(current).resolves.toMatchObject({ projectRoot: project });
    await expect(opening).resolves.toMatchObject({ projectRoot: project });
  });

  it("brings the other window to the front for a project already open there, until that window closes", async () => {
    const project = await tempDir();
    const openProjects = new OpenProjects();
    const recents = new RecentProjectsStore(join(await tempDir(), "recent.json"), vi.fn());
    await recents.add(project, new Date());
    const first = await windowSession(undefined, { recents, openProjects });
    const second = await windowSession(async () => project, { recents, openProjects });
    await first.handlers["app.openProject"]({ path: project });

    await expect(second.handlers["app.openProject"]({ path: project })).resolves.toBeNull();
    await expect(second.handlers["app.chooseProject"]({})).resolves.toBeNull();
    await expect(second.open(project)).resolves.toBeNull();
    expect(first.focusWindow).toHaveBeenCalledTimes(3);
    await expect(second.handlers["app.currentProject"]({})).resolves.toBeNull();

    first.dispose();
    await expect(second.handlers["app.openProject"]({ path: project })).resolves.toMatchObject({
      projectRoot: project,
    });
  });

  it("finds the other window through a symlink to the same folder", async () => {
    const project = await tempDir();
    const link = join(await tempDir(), "link");
    // A junction on Windows, which needs no admin rights; other systems ignore the type.
    await symlink(project, link, "junction");
    const openProjects = new OpenProjects();
    const first = await windowSession(undefined, { openProjects });
    const second = await windowSession(async () => link, { openProjects });
    await first.open(project);

    await expect(second.handlers["app.chooseProject"]({})).resolves.toBeNull();
    expect(first.focusWindow).toHaveBeenCalledOnce();
  });

  it("opens another project in a new window, keeping its own project working", async () => {
    const [a, b] = [await tempDir(), await tempDir()];
    const openProjects = new OpenProjects();
    const window = await windowSession(async () => b, { openProjects });
    await window.open(a);

    await expect(window.handlers["app.chooseProject"]({})).resolves.toBeNull();
    await expect(window.open(b)).resolves.toBeNull();

    expect(window.openInNewWindow.mock.calls).toEqual([[b], [b]]);
    await expect(window.handlers["session.getView"]({})).resolves.toMatchObject({ projectRoot: a });
    expect(openProjects.projectRoots()).toEqual([a]);
  });

  it("switches its own project in place when asked, giving the old one back", async () => {
    const [a, b] = [await tempDir(), await tempDir()];
    const openProjects = new OpenProjects();
    const window = await windowSession(async () => b, { openProjects });
    await window.open(a);

    await expect(window.handlers["app.chooseProject"]({ inThisWindow: true })).resolves.toMatchObject({
      projectRoot: b,
    });

    expect(window.openInNewWindow).not.toHaveBeenCalled();
    await expect(window.handlers["session.getView"]({})).resolves.toMatchObject({ projectRoot: b });
    expect(openProjects.projectRoots()).toEqual([b]);
  });

  it("brings the other window forward rather than switching to a project open there", async () => {
    const [a, b] = [await tempDir(), await tempDir()];
    const openProjects = new OpenProjects();
    const other = await windowSession(undefined, { openProjects });
    const window = await windowSession(async () => b, { openProjects });
    await other.open(b);
    await window.open(a);

    await expect(window.handlers["app.chooseProject"]({ inThisWindow: true })).resolves.toBeNull();

    expect(other.focusWindow).toHaveBeenCalledOnce();
    await expect(window.handlers["session.getView"]({})).resolves.toMatchObject({ projectRoot: a });
  });

  it("answers with its own project when asked for it again", async () => {
    const project = await tempDir();
    const window = await windowSession(async () => project);
    const view = await window.open(project);

    await expect(window.handlers["app.chooseProject"]({})).resolves.toEqual(view);
    expect(window.openInNewWindow).not.toHaveBeenCalled();
    expect(window.focusWindow).not.toHaveBeenCalled();
  });

  it("gives its project back when it closes", async () => {
    const project = await tempDir();
    const openProjects = new OpenProjects();
    const first = await windowSession(undefined, { openProjects });
    await first.open(project);

    first.dispose();

    expect(openProjects.projectRoots()).toEqual([]);
    const second = await windowSession(undefined, { openProjects });
    await expect(second.open(project)).resolves.toMatchObject({ projectRoot: project });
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

  it("ends the terminal when the window switches project or closes", async () => {
    const first = await tempDir();
    const second = await tempDir();
    const window = await windowSession(async () => second);
    await window.open(first);
    const { terminalId } = await window.handlers["terminal.open"]({ cols: 80, rows: 24 });

    await window.handlers["app.chooseProject"]({ inThisWindow: true });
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

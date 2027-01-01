import { spawn } from "node:child_process";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  listSystemProcesses,
  parseLsof,
  parsePs,
  parseWindowsProcesses,
  plainTerminalText,
  projectProcesses,
  type RunningProcess,
  renderRunningProcesses,
  renderTerminals,
  restartNotice,
  runningProcesses,
} from "./running-app.js";
import { makeRepoWithCommit, useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();
const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 1, 12);

describe("reading the system's process lists", () => {
  it("reads ps, with its elapsed time of any length", () => {
    const output = "    1     0 9-01:02:03 /sbin/launchd\n  501   500      02:05 node server.js --port 3000\n\n";

    expect(parsePs(output, NOW)).toEqual([
      { pid: 1, parentPid: 0, startedAt: NOW - ((9 * 24 + 1) * 3600 + 2 * 60 + 3) * 1000, command: "/sbin/launchd" },
      { pid: 501, parentPid: 500, startedAt: NOW - 125_000, command: "node server.js --port 3000" },
    ]);
  });

  it("reads the folders lsof lists", () => {
    expect(parseLsof("p501\nfcwd\nn/Users/jw/my app\np502\nfcwd\nn/\n")).toEqual(
      new Map([
        [501, "/Users/jw/my app"],
        [502, "/"],
      ]),
    );
  });

  it("reads what PowerShell prints", () => {
    const found = { pid: 7, parentPid: 1, startedAt: NOW, command: "python C:\\app\\main.py" };
    expect(parseWindowsProcesses(JSON.stringify([found]))).toEqual([found]);
  });

  it.skipIf(process.platform === "win32")("finds a real program by the folder it runs in", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    const app = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { cwd: root });
    try {
      await new Promise((resolve) => app.stdout.once("data", resolve));
      const listed = (await listSystemProcesses()) ?? expect.fail("no processes");
      const found = projectProcesses(listed, { root, terminals: [], ownPid: -1 });
      expect(found.map(({ pid }) => pid)).toEqual([app.pid]);
    } finally {
      app.kill();
    }
  });
});

describe("what runs from the project", () => {
  const at = (pid: number, parentPid: number, command: string, cwd?: string) => ({
    pid,
    parentPid,
    startedAt: NOW,
    command,
    ...(cwd === undefined ? {} : { cwd }),
  });

  it("is what its terminals started and what runs in its folder, without shells and LarkCode's own", () => {
    const all = [
      at(10, 1, "/Applications/LarkCode", "/"),
      at(11, 10, "-zsh", "/work/app"),
      at(12, 11, "npm run dev", "/work/app"),
      at(13, 12, "sh -c node server.js", "/work/app"),
      at(14, 13, "node server.js", "/elsewhere"),
      at(15, 10, "git status", "/work/app"),
      at(20, 1, "cargo run", "/work/app/api"),
      at(21, 1, "ruby app.rb", "/work/app-two"),
      at(22, 1, "vim main.go", "/work/app"),
    ];
    const terminals = [{ name: "Terminal 1", pid: 11, output: "" }];

    const found = projectProcesses(all, { root: "/work/app", terminals, ownPid: 10 });

    expect(found.map(({ pid, terminal, startedBy }) => ({ pid, terminal, startedBy }))).toEqual([
      { pid: 12, terminal: "Terminal 1", startedBy: undefined },
      { pid: 14, terminal: "Terminal 1", startedBy: 12 },
      { pid: 20, terminal: undefined, startedBy: undefined },
    ]);
  });

  it("goes by the command line where the OS doesn't tell the folder", () => {
    // With a drive letter on Windows, as its command lines have.
    const main = (folder: string) => resolve("/work", folder, "main.py");
    const all = [at(1, 0, `python "${main("app")}"`), at(2, 0, `python ${main("app-two")}`)];
    expect(projectProcesses(all, { root: "/work/app", terminals: [], ownPid: 9 }).map(({ pid }) => pid)).toEqual([1]);
  });

  it("comes with the files changed since it started, without tests and docs", async () => {
    const root = await makeRepoWithCommit(await tempDir());
    await mkdir(join(root, "src"));
    const write = async (path: string, minutes: number) => {
      await writeFile(join(root, path), "x\n");
      await utimes(join(root, path), new Date(NOW), new Date(NOW + minutes * MINUTE));
    };
    await write("src/old.py", -5);
    await write("src/render.py", 5);
    await write("src/app.py", 9);
    await write("src/test_app.py", 9);
    await write("NOTES.md", 9);

    const found = await runningProcesses(root, { listProcesses: async () => [at(20, 1, "python src/app.py", root)] });

    const changed = found?.[0]?.changedSince
      .map(({ path }) => path)
      .filter((path) => path.startsWith("src") || path === "NOTES.md");
    expect(changed).toEqual(["src/app.py", "src/render.py"]);
  });

  it("is unknown when the processes can't be listed, which the prompt leaves out", async () => {
    const running = await runningProcesses("/work/app", { listProcesses: async () => undefined });
    expect(running).toBeUndefined();
    expect(renderRunningProcesses(running)).toBeUndefined();
    expect(restartNotice(running, ["a.js"])).toBeUndefined();
  });
});

describe("telling the user to start the app again", () => {
  const CHANGED = [{ path: "server/og.js", changedAt: NOW - MINUTE }];
  const app = (overrides: Partial<RunningProcess> = {}): RunningProcess => ({
    pid: 12,
    parentPid: 11,
    startedAt: NOW - 47 * MINUTE,
    command: "npm run dev",
    terminal: "Terminal 1",
    changedSince: CHANGED,
    ...overrides,
  });

  it("names the command, its terminal and its age when it is older than the change", () => {
    expect(restartNotice([app()], ["server/og.js"], NOW)).toBe(
      "Your app was already running before this change: `npm run dev` in Terminal 1, started 47 minutes ago. If it " +
        "doesn't pick up changes by itself, stop it and start it again (build it again first if it has a build step) " +
        "before you try the change.",
    );
  });

  it("says nothing when nothing runs, the change is elsewhere, or a watcher started the app again", () => {
    expect(restartNotice([], ["server/og.js"], NOW)).toBeUndefined();
    expect(restartNotice([app()], ["README.md"], NOW)).toBeUndefined();
    const restarted = app({ pid: 14, startedBy: 12, startedAt: NOW, changedSince: [] });
    expect(restartNotice([app(), restarted], ["server/og.js"], NOW)).toBeUndefined();
  });

  it("hides credentials given on the command line", () => {
    const command = "serve --api-key sk-123 --password=hunter2 postgres://me:pw@db/x";
    const shown = renderRunningProcesses([app({ command })], NOW);
    expect(shown).toContain("serve --api-key (hidden) --password=(hidden) postgres://me:(hidden)@db/x");
  });
});

describe("what the terminals printed", () => {
  it("reads as the user sees it: no colours or titles, and only the last of a line written over", () => {
    const raw =
      "\u001b]0;my app\u0007\u001b[32m$ npm x\bstart\u001b[0m\r\n10%\r55%\r100%\r\n\r\n\r\n\r\n\u001b[31mError: no font\u001b[39m\r\n";
    expect(plainTerminalText(raw)).toBe("$ npm start\n100%\n\nError: no font");
  });

  it("keeps the end of a long output, which has the latest error", async () => {
    const root = await tempDir();
    const text = await renderTerminals(root, [
      { name: "Terminal 1", pid: 1, output: `${"line\n".repeat(5000)}Error: boom` },
    ]);
    expect(text).toMatch(/^Terminal 1 printed:\n\[earlier output left out\]\n[\s\S]*Error: boom$/);
    expect(text.length).toBeLessThan(8_000);
  });

  it("says so when no terminal is open", async () => {
    expect(await renderTerminals("/work/app", [])).toBe("No terminal is open in LarkCode's Terminal panel.");
  });
});

import { execFile } from "node:child_process";
import { readlink, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { t } from "@larkcode/i18n";
import { fileKind } from "@larkcode/schema";
import { z } from "zod";
import { isInside } from "./command-files.js";
import { envFilesNear, hideValuesIn } from "./env-output.js";
import { isGeneratedPath } from "./generated-files.js";
import { GitHelper } from "./git.js";
import { realPathOfNearest } from "./state-dir.js";

// A bug can be in what runs rather than in the code: a server started before the last fix goes on running the old code
// in any language that loads it once. So LarkCode looks at what runs from the project, and what has changed since.

/** How long listing the computer's processes may take; the chat goes on without them after that. */
const LIST_TIMEOUT_MS = 5_000;

/** The size of a process listing, in bytes, past which it is given up on. */
const MAX_LISTING_BYTES = 20_000_000;

/** Most processes, and most changed files of each, that are named. */
const MAX_PROCESSES = 12;
const MAX_CHANGED_FILES = 8;

const MAX_COMMAND_CHARS = 160;

/** Start times are only known to the second, so a file counts as changed since only when it is newer by more than this. */
const START_MARGIN_MS = 2_000;

/** Most characters of the terminals' output that are shown, over all of them. */
const MAX_TERMINAL_CHARS = 7_000;

/** Shells, editors, pagers and other tools people leave open in a project, none of which is the project's app. */
const NOT_THE_APP = new Set(
  (
    "sh bash zsh fish dash ksh tcsh csh login pwsh powershell cmd conhost tmux screen vi vim nvim nano emacs less more " +
    "man tail top htop git ssh claude codex"
  ).split(" "),
);

/** A process on the user's computer. */
export interface SystemProcess {
  pid: number;
  parentPid: number;
  startedAt: number;
  command: string;
  /** The folder it runs in; unset where the OS doesn't say. */
  cwd?: string;
}

/** Lists the user's processes, or returns undefined when that can't be done here. */
export type ProcessLister = (signal?: AbortSignal) => Promise<SystemProcess[] | undefined>;

/** One of the client's terminals: its shell's process and what it has printed. */
export interface TerminalOutput {
  /** As the user sees it, such as "Terminal 1". */
  name: string;
  pid: number;
  output: string;
}

/** A process that runs from the project. */
export interface RunningProcess extends SystemProcess {
  /** The terminal it was started in, when it is one of the client's. */
  terminal?: string;
  /** The process of the project that started it, past any shell in between; unset for the first of them. */
  startedBy?: number;
  /** The project's files changed since it started, newest first. */
  changedSince: { path: string; changedAt: number }[];
}

/** Where to look for the running app. */
export interface RunningAppOptions {
  listProcesses?: ProcessLister;
  terminals?: () => readonly TerminalOutput[];
  signal?: AbortSignal;
}

/**
 * What runs from the project at `projectRoot`, in a terminal of LarkCode's or anywhere else on the computer, with the
 * files that changed since each process started. LarkCode's own processes and bare shells are left out. Undefined when
 * the processes can't be listed.
 */
export async function runningProcesses(
  projectRoot: string,
  options: RunningAppOptions = {},
): Promise<RunningProcess[] | undefined> {
  const { listProcesses = listSystemProcesses, terminals = () => [], signal } = options;
  const all = await listProcesses(signal);
  if (all === undefined) return undefined;
  const running = projectProcesses(all, { root: projectRoot, terminals: terminals(), ownPid: process.pid });
  if (running.length === 0) return [];
  const changes = await changeTimes(projectRoot, signal);
  return running.map((found) => ({
    ...found,
    changedSince: changes.filter(({ changedAt }) => changedAt > found.startedAt + START_MARGIN_MS),
  }));
}

/** A process of the project, before what changed since it started is known. */
type ProjectProcess = Omit<RunningProcess, "changedSince">;

/** The processes among `all` that belong to the project: started in one of its terminals, or running in its folder. */
export function projectProcesses(
  all: readonly SystemProcess[],
  { root, terminals, ownPid }: { root: string; terminals: readonly TerminalOutput[]; ownPid: number },
): ProjectProcess[] {
  const byPid = new Map(all.map((found) => [found.pid, found]));
  const terminalNames = new Map(terminals.map(({ pid, name }) => [pid, name]));
  const roots = [...new Set([resolve(root), realPathOfNearest(resolve(root))])];
  const ancestorsOf = (pid: number): number[] => {
    const pids: number[] = [];
    for (let at = byPid.get(pid)?.parentPid; at !== undefined && !pids.includes(at); at = byPid.get(at)?.parentPid) {
      pids.push(at);
    }
    return pids;
  };
  const own = new Set([ownPid, ...ancestorsOf(ownPid)]);
  const byPlaceAndAge = (a: ProjectProcess, b: ProjectProcess) =>
    Number(b.terminal !== undefined) - Number(a.terminal !== undefined) || a.startedAt - b.startedAt;
  const found = all
    .flatMap((one): ProjectProcess[] => {
      if (own.has(one.pid) || NOT_THE_APP.has(programName(one.command))) return [];
      const ancestors = ancestorsOf(one.pid);
      const terminalPid = ancestors.find((pid) => terminalNames.has(pid));
      const terminal = terminalPid === undefined ? undefined : terminalNames.get(terminalPid);
      if (terminal !== undefined) return [{ ...one, terminal }];
      // Anything else LarkCode started is its own: a check, a git command.
      if (ancestors.includes(ownPid)) return [];
      const { cwd, command } = one;
      const isHere =
        cwd === undefined ? roots.some((dir) => namesFolder(command, dir)) : roots.some((dir) => isInside(dir, cwd));
      return isHere ? [one] : [];
    })
    .sort(byPlaceAndAge)
    .slice(0, MAX_PROCESSES);
  const pids = new Set(found.map(({ pid }) => pid));
  return found.map((one) => {
    const startedBy = ancestorsOf(one.pid).find((pid) => pids.has(pid));
    return startedBy === undefined ? one : { ...one, startedBy };
  });
}

/** Whether `command` names `dir` or something in it, for an OS that doesn't tell where a process runs. */
function namesFolder(command: string, dir: string): boolean {
  const normal = (text: string) => text.replaceAll("\\", "/").toLowerCase();
  return normal(command).includes(`${normal(dir)}/`);
}

/** The program a command line runs, without its folder, a login shell's dash or `.exe`. */
function programName(command: string): string {
  const program = /^"([^"]+)"|^(\S+)/.exec(command.trim());
  const name = (program?.[1] ?? program?.[2] ?? "").split(/[\\/]/).at(-1) ?? "";
  return name
    .replace(/^-/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

/** When each of the project's files last changed, newest first. Tests and generated files don't run in the app. */
async function changeTimes(root: string, signal?: AbortSignal): Promise<{ path: string; changedAt: number }[]> {
  const paths = (await new GitHelper(root, { signal }).listFiles()).filter(
    (path) => fileKind(path) !== "test" && !isGeneratedPath(path) && !/\.mdx?$/i.test(path),
  );
  const times = await Promise.all(
    paths.map(async (path) => {
      // A file git still lists may be deleted by now.
      const info = await stat(resolve(root, path)).catch(() => undefined);
      return info === undefined ? [] : [{ path, changedAt: info.mtimeMs }];
    }),
  );
  return times.flat().sort((a, b) => b.changedAt - a.changedAt);
}

/** What runs from the project, as prompt text; undefined when nothing does or nobody can tell. */
export function renderRunningProcesses(
  running: readonly RunningProcess[] | undefined,
  now: number = Date.now(),
): string | undefined {
  if (running === undefined || running.length === 0) return undefined;
  const lines = running.map(({ pid, command, terminal, startedAt, changedSince }) => {
    const more = changedSince.length - MAX_CHANGED_FILES;
    const changed = changedSince
      .slice(0, MAX_CHANGED_FILES)
      .map(({ path, changedAt }) => `${path} (${ago(now - changedAt)})`)
      .join(", ");
    return (
      `- \`${shownCommand(command)}\` (process ${pid}${terminal === undefined ? "" : `, in ${terminal}`}), started ` +
      `${ago(now - startedAt)}. ` +
      (changedSince.length === 0
        ? "No project file has changed since."
        : `Changed since it started: ${changed}${more > 0 ? ` and ${more} more` : ""}.`)
    );
  });
  return `Running from the project now, as the user's computer reports it:\n${lines.join("\n")}`;
}

/**
 * The line that tells the user their running app may not have the change to `files` yet; undefined when nothing that
 * runs is older than it, or a part of the app has started again since, as one that reloads itself does.
 */
export function restartNotice(
  running: readonly RunningProcess[] | undefined,
  files: readonly string[],
  now: number = Date.now(),
): string | undefined {
  const changed = new Set(files);
  const isOld = ({ changedSince }: RunningProcess) => changedSince.some(({ path }) => changed.has(path));
  const app = running?.find(
    (top) => top.startedBy === undefined && withDescendants(top, running).every((part) => isOld(part)),
  );
  if (app === undefined) return undefined;
  const where = app.terminal === undefined ? "" : t` in ${app.terminal}`;
  return t`Your app was already running before this change: \`${shownCommand(app.command)}\`${where}, started ${ago(now - app.startedAt)}. If it doesn't pick up changes by itself, stop it and start it again (build it again first if it has a build step) before you try the change.`;
}

function withDescendants(top: RunningProcess, running: readonly RunningProcess[]): RunningProcess[] {
  const found = [top];
  // Grows as it goes, so the children of a child are found too.
  for (const parent of found) {
    found.push(...running.filter((other) => other.startedBy === parent.pid && !found.includes(other)));
  }
  return found;
}

/** What the terminals printed last, as plain text with the values of the project's env files hidden. */
export async function renderTerminals(root: string, terminals: readonly TerminalOutput[]): Promise<string> {
  if (terminals.length === 0) return "No terminal is open in LarkCode's Terminal panel.";
  const envFiles = await envFilesNear(root, { cwd: root, command: [] });
  const room = Math.floor(MAX_TERMINAL_CHARS / terminals.length);
  return terminals
    .map(({ name, output }) => {
      const text = hideValuesIn(plainTerminalText(output), envFiles);
      const end = text.length > room ? `[earlier output left out]\n${text.slice(-room)}` : text;
      return `${name} printed:\n${end || "(nothing)"}`;
    })
    .join("\n\n");
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const BACKSPACE = String.fromCharCode(8);
/** Titles and links (OSC), colours and cursor moves (CSI), and the short escapes. */
const TERMINAL_CODES = new RegExp(
  `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}[ -/]*[0-~]`,
  "g",
);

/** A terminal's raw output as the text it shows: no colours, and only the last state of a line written over. */
export function plainTerminalText(raw: string): string {
  return raw
    .replace(TERMINAL_CODES, "")
    .split(/\r*\n/)
    .map((line) => {
      const last = line.split("\r").findLast((part) => part.trim() !== "") ?? "";
      let text = "";
      for (const char of last) text = char === BACKSPACE ? text.slice(0, -1) : text + char;
      return text.replaceAll(BEL, "").trimEnd();
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A command line for the chat: no credentials given as options, and not too long. */
function shownCommand(command: string): string {
  const safe = command
    .replace(/(--?[\w-]*(?:key|token|secret|passw(?:or)?d|auth)[\w-]*)(=|\s+)("[^"]*"|\S+)/gi, "$1$2(hidden)")
    .replace(/(:\/\/[^/\s:@]*:)[^/\s@]+@/g, "$1(hidden)@")
    .replaceAll("`", "'");
  return safe.length > MAX_COMMAND_CHARS ? `${safe.slice(0, MAX_COMMAND_CHARS)}…` : safe;
}

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return t`less than a minute ago`;
  if (minutes < 120) return t`${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t`${hours} hours ago` : t`${Math.round(hours / 24)} days ago`;
}

const run = promisify(execFile);

/** Lists the user's own processes with the system's tools (`ps`, and PowerShell on Windows). */
export const listSystemProcesses: ProcessLister = async (signal) => {
  const options = { signal, timeout: LIST_TIMEOUT_MS, maxBuffer: MAX_LISTING_BYTES, windowsHide: true };
  try {
    if (process.platform === "win32") {
      const { stdout } = await run(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LISTING],
        options,
      );
      return parseWindowsProcesses(stdout);
    }
    // Each column on its own: with `pid=,ppid=` in one option, BSD's ps takes the rest as the first column's title.
    const columns = ["pid=", "ppid=", "etime=", "command="].flatMap((column) => ["-o", column]);
    const { stdout } = await run("ps", ["xww", ...columns], options);
    const found = parsePs(stdout, Date.now());
    const folders = await processFolders(
      found.map(({ pid }) => pid),
      options,
    );
    return found.map((one) => ({ ...one, cwd: folders.get(one.pid) ?? "/" }));
  } catch (err) {
    if (signal?.aborted) throw err;
    // No ps in a minimal container, or a computer too busy to answer: the chat does without.
    return undefined;
  }
};

/** The folder each process runs in, for those the OS tells about. */
async function processFolders(
  pids: readonly number[],
  options: { signal?: AbortSignal; timeout: number; maxBuffer: number },
): Promise<Map<number, string>> {
  if (process.platform === "linux") {
    const found = await Promise.all(
      pids.map(async (pid) => [pid, await readlink(`/proc/${pid}/cwd`).catch(() => undefined)] as const),
    );
    return new Map(found.flatMap(([pid, cwd]) => (cwd === undefined ? [] : [[pid, cwd] as const])));
  }
  const args = ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"];
  const stdout = await run("lsof", args, options).then(
    (result) => result.stdout,
    (err: unknown) => {
      // It fails when one of the processes has ended since, and lists the others all the same.
      const partial = z.object({ stdout: z.string().min(1) }).safeParse(err);
      if (options.signal?.aborted || !partial.success) throw err;
      return partial.data.stdout;
    },
  );
  return parseLsof(stdout);
}

/** The processes in the output of `ps` with the columns pid, ppid, etime and command. */
export function parsePs(output: string, now: number): SystemProcess[] {
  return output.split("\n").flatMap((line) => {
    const [, pid, parentPid, elapsed = "", command = ""] = /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.+)$/.exec(line) ?? [];
    if (pid === undefined) return [];
    return [
      { pid: Number(pid), parentPid: Number(parentPid), startedAt: now - elapsedMs(elapsed), command: command.trim() },
    ];
  });
}

/** `ps`'s elapsed time, `[[days-]hours:]minutes:seconds`, in milliseconds. */
function elapsedMs(elapsed: string): number {
  const [clock = "", days = "0"] = elapsed.split("-").reverse();
  const [seconds = 0, minutes = 0, hours = 0] = clock.split(":").reverse().map(Number);
  return (((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/** The folders in the output of `lsof -d cwd -Fpn`: a `p` line with the process, then an `n` line with its folder. */
export function parseLsof(output: string): Map<number, string> {
  const folders = new Map<number, string>();
  let pid: number | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined) folders.set(pid, line.slice(1));
  }
  return folders;
}

const WINDOWS_LISTING =
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine " +
  "-and $_.CreationDate } | ForEach-Object { @{ pid = $_.ProcessId; parentPid = $_.ParentProcessId; startedAt = " +
  "([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); command = $_.CommandLine } } | ConvertTo-Json -Compress";

const WindowsProcessesSchema = z.array(
  z.object({ pid: z.number(), parentPid: z.number(), startedAt: z.number(), command: z.string() }),
);

/** The processes `WINDOWS_LISTING` prints. Windows doesn't say which folder they run in. */
export function parseWindowsProcesses(output: string): SystemProcess[] {
  return WindowsProcessesSchema.parse(JSON.parse(output));
}

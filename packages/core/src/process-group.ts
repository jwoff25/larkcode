import type { ChildProcess, SpawnOptions } from "node:child_process";
import crossSpawn from "cross-spawn";

/** How long a command's processes get to stop by themselves before they are killed. */
const STOP_GRACE_MS = 3_000;
/** How long what a command started may outlive it, to finish writing, before it is stopped. */
const LEFTOVER_GRACE_MS = 500;
const POLL_MS = 25;

const isWindows = process.platform === "win32";

/** The commands whose processes may still run, by the id of the first. */
const running = new Set<number>();

/**
 * Starts a project's command so that `stopProcesses` can also stop what it starts: `npm run dev` runs the real server as
 * a child, and stopping only npm leaves the server running for good. On macOS and Linux the command gets its own process
 * group for that; on Windows `taskkill /T` follows the tree. No shell is involved.
 */
export function startCommand(program: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const child = crossSpawn(program, [...args], { ...options, detached: !isWindows, windowsHide: true });
  if (child.pid !== undefined) {
    if (running.size === 0) {
      process.off("exit", killAllCommands);
      process.on("exit", killAllCommands);
    }
    running.add(child.pid);
  }
  return child;
}

/** Stops a command and everything it started: politely first, then for good. Does nothing when all have ended. */
export async function stopProcesses(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return;
  if (isWindows) {
    if (child.exitCode === null && child.signalCode === null) await killTree(pid);
  } else if (signalGroup(pid, "SIGTERM") && !(await groupEnds(pid, STOP_GRACE_MS))) {
    signalGroup(pid, "SIGKILL");
    await groupEnds(pid, STOP_GRACE_MS);
  }
  running.delete(pid);
}

/** Stops what a command that has ended left running, such as a server its tests started and never closed. */
export async function stopLeftovers(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return;
  if (isWindows || (await groupEnds(child.pid, LEFTOVER_GRACE_MS))) running.delete(child.pid);
  else await stopProcesses(child);
}

/** Kills every command that still runs, at once: LarkCode is closing, and in groups of their own they would go on. */
export function killAllCommands(): void {
  for (const pid of running) {
    if (isWindows) crossSpawn.sync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    else signalGroup(pid, "SIGKILL");
  }
  running.clear();
}

/** Sends `signal` to a process group; false when nothing is left in it. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-pid, signal);
  } catch {
    // ESRCH: the group is empty. EPERM: macOS says so of a group whose processes have all ended.
    return false;
  }
}

async function groupEnds(pid: number, withinMs: number): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const killer = crossSpawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    killer.on("error", () => resolve());
    killer.on("close", () => resolve());
  });
}

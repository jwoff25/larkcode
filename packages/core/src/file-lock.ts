import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "@larkcode/i18n";
import { hasErrorCode, LarkCodeError } from "./errors.js";

/** A lock older than this was left by a process that died: nothing done under one takes this long. */
const STALE_LOCK_MS = 60_000;
/** Longer than `STALE_LOCK_MS`, so a lock left behind is taken over rather than waited out. */
const LOCK_WAIT_MS = 75_000;
const LOCK_POLL_MS = 50;

/**
 * Runs `task` while holding `path`.lock, so only one process (the desktop app, a CLI command) changes the file at
 * `path` at a time. Others wait their turn.
 * @throws LarkCodeError when the lock can't be had in time.
 */
export async function withFileLock<T>(path: string, task: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!(await tryLock(lock))) {
    if (Date.now() > deadline) throw new LarkCodeError(t`${path} is in use by another LarkCode. Try again.`);
    if (await isStale(lock)) await rm(lock, { force: true });
    else await sleep(LOCK_POLL_MS);
  }
  try {
    return await task();
  } finally {
    await rm(lock, { force: true });
  }
}

async function tryLock(lock: string): Promise<boolean> {
  try {
    await (await open(lock, "wx", 0o600)).close();
    return true;
  } catch (err) {
    // Windows answers EPERM for a moment while a deleted lock goes away.
    if (hasErrorCode(err, "EEXIST") || (process.platform === "win32" && hasErrorCode(err, "EPERM"))) return false;
    throw err;
  }
}

async function isStale(lock: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(lock)).mtimeMs > STALE_LOCK_MS;
  } catch (err) {
    // Released since: not stale, just free.
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "EPERM")) return false;
    throw err;
  }
}

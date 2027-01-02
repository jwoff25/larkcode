import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { t } from "@larkcode/i18n";
import { errorMessage, hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { projectsDir, realPathOfNearest } from "./state-dir.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";

/** Files that tell LarkCode's own `.harness/` from a folder of that name someone else made. */
const STATE_MARKERS = [HARNESS_FILES.config, HARNESS_FILES.cursor, HARNESS_FILES.plan, HARNESS_FILES.log];

/** Folders older versions backed `.harness/` up in, for a project that wasn't a git repository. */
const LEGACY_BACKUP_PREFIX = `${HARNESS_DIR}-backup-`;

/**
 * Gets a project's state folder ready to use, before anything reads it: moves a `.harness/` an older version kept in
 * the project to where state lives now (`projectStateDir`), and finds the state again when the project's folder was
 * moved or renamed. Every client calls this when it opens a project. A project that needs neither isn't touched.
 *
 * The old folder is only deleted once every file in its copy has been compared with it.
 * @returns what was moved, one sentence each, for the user.
 * @throws LarkCodeError when the copy doesn't match (nothing is deleted then).
 */
export async function openProjectState(projectRoot: string): Promise<string[]> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const notices: string[] = [];
  if (await hasLegacyState(root)) notices.push(...(await moveLegacyState(store)));
  for (const name of await legacyBackups(root)) {
    const target = `${store.dir}-backup-${name.slice(LEGACY_BACKUP_PREFIX.length)}`;
    await copyVerified(join(root, name), target);
    await rm(join(root, name), { recursive: true, force: true, maxRetries: 5 });
    notices.push(t`Moved the backup ${name} out of the project, to ${target}.`);
  }
  if (!(await store.exists())) {
    const from = await findMovedState(root);
    if (from === undefined) return notices;
    await rename(from.dir, store.dir);
    await store.writeProjectRecord();
    notices.push(t`This project used to be at ${from.root}, so LarkCode carried its session over.`);
  } else if (!(await store.has(HARNESS_FILES.project))) {
    await store.writeProjectRecord();
  }
  return notices;
}

/** Whether an older version left its state in the project at `root`, for `openProjectState` to move. */
export function hasLegacyState(root: string): Promise<boolean> {
  return isLegacyState(join(root, HARNESS_DIR));
}

/** Moves the project's `.harness/` to its state folder, or beside it when the project already has newer state there. */
async function moveLegacyState(store: HarnessStore): Promise<string[]> {
  const legacy = join(store.projectRoot, HARNESS_DIR);
  const notices: string[] = [];
  try {
    if (!(await store.exists())) {
      await copyVerified(legacy, store.dir);
      await store.writeProjectRecord();
      notices.push(t`Moved LarkCode's files for this project out of ${HARNESS_DIR}/ in the project, to ${store.dir}.`);
    } else if (!(await hasSameFiles(legacy, store.dir))) {
      const aside = `${store.dir}-old-${Date.now()}`;
      await copyVerified(legacy, aside);
      notices.push(
        t`This project already had its LarkCode files in ${store.dir}, so those are used. The ${HARNESS_DIR}/ folder that was still in the project is now ${aside}.`,
      );
    }
  } catch (err) {
    // Another LarkCode process opening the project at the same moment moved it first.
    if (!(await isLegacyState(legacy)) && (await store.exists())) return [];
    throw err;
  }
  await rm(legacy, { recursive: true, force: true, maxRetries: 5 });
  return notices;
}

/**
 * Copies the folder `from` to `to`, which must not exist: into a temporary folder first, compared file by file, and
 * then renamed, so `to` is never there half-written.
 */
async function copyVerified(from: string, to: string): Promise<void> {
  const temporary = join(dirname(to), `.incoming-${randomUUID()}`);
  await mkdir(dirname(to), { recursive: true });
  try {
    await cp(from, temporary, { recursive: true, dereference: true, preserveTimestamps: true });
    if (!(await hasSameFiles(from, temporary))) {
      throw new LarkCodeError(
        t`${from} changed while LarkCode was moving it to ${to}. Nothing was deleted; try again.`,
      );
    }
    await rename(temporary, to);
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Whether every file below `from` is below `to` with the same bytes. */
async function hasSameFiles(from: string, to: string): Promise<boolean> {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, copy] = [join(from, entry.name), join(to, entry.name)];
    if ((await stat(source)).isDirectory()) {
      if (!(await isDirectory(copy)) || !(await hasSameFiles(source, copy))) return false;
      continue;
    }
    const [expected, actual] = await Promise.all([readFile(source), readFile(copy).catch(() => undefined)]);
    if (actual === undefined || !expected.equals(actual)) return false;
  }
  return true;
}

/**
 * The state folder of a project that was moved to `root`: one whose recorded folder is gone and whose approved commit
 * is in `root`'s repository, which only the same repository has. Undefined when there is none, or more than one.
 */
async function findMovedState(root: string): Promise<{ dir: string; root: string } | undefined> {
  const orphans = await orphanedStates();
  if (orphans.length === 0) return undefined;
  const git = new GitHelper(root);
  if (!(await isDirectory(root)) || !(await git.isRepo())) return undefined;
  // Below the repository's top, another folder of the same repository would match too, so the name must as well.
  const isTop = (await git.prefix()) === "";
  const matches: { dir: string; root: string }[] = [];
  for (const orphan of orphans) {
    if (!isTop && basename(orphan.root) !== basename(realPathOfNearest(root))) continue;
    if ((await git.resolveRef(orphan.approvedSha)) !== undefined) matches.push(orphan);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/** The state folders whose project folder no longer exists. Ones that can't be read are passed over. */
async function orphanedStates(): Promise<{ dir: string; root: string; approvedSha: string }[]> {
  let names: string[];
  try {
    names = await readdir(projectsDir());
  } catch (err) {
    if (hasErrorCode(err, "ENOENT")) return [];
    throw err;
  }
  const states = await Promise.all(
    names.map(async (name) => {
      const dir = join(projectsDir(), name);
      const store = new HarnessStore(dir, dir);
      const [record, cursor] = await Promise.all([
        store.tryReadProjectRecord().catch(() => undefined),
        store.readCursor().catch(() => undefined),
      ]);
      if (!record || !cursor?.approvedSha || (await isDirectory(record.root))) return [];
      return [{ dir, root: record.root, approvedSha: cursor.approvedSha }];
    }),
  );
  return states.flat();
}

/** Whether `dir` is a folder LarkCode kept state in, rather than something else of that name. */
async function isLegacyState(dir: string): Promise<boolean> {
  if (!(await isDirectory(dir))) return false;
  const found = await Promise.all(STATE_MARKERS.map((file) => exists(join(dir, file))));
  return found.includes(true);
}

async function legacyBackups(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && e.name.startsWith(LEGACY_BACKUP_PREFIX)).map((e) => e.name);
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return [];
    throw new LarkCodeError(t`Couldn't read ${root}: ${errorMessage(err)}`, { cause: err });
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return false;
    throw err;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (hasErrorCode(err, "ENOENT") || hasErrorCode(err, "ENOTDIR")) return false;
    throw err;
  }
}

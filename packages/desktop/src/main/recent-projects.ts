import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { hasErrorCode } from "@stepwise/core";
import { type RecentProject, RecentProjectSchema } from "@stepwise/rpc";
import { z } from "zod";

/** How many recent projects the start screen lists. */
export const RECENT_PROJECTS_LIMIT = 10;

const RecentProjectsFileSchema = z.strictObject({ projects: z.array(RecentProjectSchema) });

/** `projects` with `projectRoot` moved (or added) to the front, opened at `now`, and the list capped. */
export function withRecentProject(projects: readonly RecentProject[], projectRoot: string, now: Date): RecentProject[] {
  const path = resolve(projectRoot);
  const opened = { path, name: basename(path) || path, openedAt: now.toISOString() };
  return [opened, ...projects.filter((p) => p.path !== path)].slice(0, RECENT_PROJECTS_LIMIT);
}

/** The recent-projects list, kept in a JSON file in the app's data folder. */
export class RecentProjectsStore {
  constructor(
    readonly file: string,
    /** Told when the file can't be read as a list; the list then starts empty rather than blocking the app. */
    private readonly onInvalid: (problem: string) => void,
  ) {}

  /** The saved list, most recent first; empty when there is no file yet. */
  async read(): Promise<RecentProject[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (err) {
      if (hasErrorCode(err, "ENOENT")) return [];
      throw err;
    }
    const parsed = RecentProjectsFileSchema.safeParse(safeJson(text));
    if (parsed.success) return parsed.data.projects;
    this.onInvalid(`${this.file} is not a valid recent-projects list; starting a new one.`);
    return [];
  }

  /** Records that `projectRoot` was opened at `now`. Writes atomically, so a crash never leaves half a file. */
  async add(projectRoot: string, now: Date): Promise<RecentProject[]> {
    const projects = withRecentProject(await this.read(), projectRoot, now);
    await mkdir(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify({ projects }, null, 2)}\n`, "utf8");
    await rename(temp, this.file);
    return projects;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON at all: the schema check that follows reports it as an invalid list.
    return undefined;
  }
}

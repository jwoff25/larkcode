import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RECENT_PROJECTS_LIMIT, RecentProjectsStore, withRecentProject } from "./recent-projects.js";

const NOW = new Date("2026-11-29T10:00:00.000Z");
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
});

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "larkcode-recent-"));
  dirs.push(dir);
  return join(dir, "nested", "recent-projects.json");
}

describe("withRecentProject", () => {
  it("moves a reopened project to the front instead of listing it twice", () => {
    const first = withRecentProject([], "/work/a", new Date("2026-11-01T00:00:00.000Z"));
    const second = withRecentProject(first, "/work/b", NOW);

    expect(withRecentProject(second, "/work/a", NOW).map((p) => p.path)).toEqual([
      resolve("/work/a"),
      resolve("/work/b"),
    ]);
  });

  it("keeps only the most recent projects", () => {
    let projects = withRecentProject([], "/work/0", NOW);
    for (let i = 1; i <= RECENT_PROJECTS_LIMIT + 2; i++) projects = withRecentProject(projects, `/work/${i}`, NOW);

    expect(projects).toHaveLength(RECENT_PROJECTS_LIMIT);
    expect(projects[0]).toEqual({
      path: resolve(`/work/${RECENT_PROJECTS_LIMIT + 2}`),
      name: `${RECENT_PROJECTS_LIMIT + 2}`,
      openedAt: NOW.toISOString(),
    });
  });
});

describe("RecentProjectsStore", () => {
  it("starts empty, then saves and reads back what was opened", async () => {
    const store = new RecentProjectsStore(await tempFile(), vi.fn());

    expect(await store.read()).toEqual([]);
    await store.add("/work/demo", NOW);

    expect(await store.read()).toEqual([{ path: resolve("/work/demo"), name: "demo", openedAt: NOW.toISOString() }]);
    expect(JSON.parse(await readFile(store.file, "utf8"))).toHaveProperty("projects");
  });

  it("reports an unreadable file and starts a new list", async () => {
    const file = await tempFile();
    const store = new RecentProjectsStore(file, vi.fn());
    await store.add("/work/demo", NOW);
    await writeFile(file, "{ not json");
    const onInvalid = vi.fn();

    expect(await new RecentProjectsStore(file, onInvalid).read()).toEqual([]);
    expect(onInvalid).toHaveBeenCalledWith(`${file} is not a valid recent-projects list; starting a new one.`);
  });

  it("keeps every project when several are added at once, as from two windows", async () => {
    const store = new RecentProjectsStore(await tempFile(), vi.fn());

    await Promise.all(["/work/a", "/work/b", "/work/c"].map((path) => store.add(path, NOW)));

    expect((await store.read()).map((p) => p.path).sort()).toEqual(
      [resolve("/work/a"), resolve("/work/b"), resolve("/work/c")].sort(),
    );
  });
});

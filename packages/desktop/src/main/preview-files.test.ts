import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mayOpen, previewFile } from "./preview-files.js";

let root: string;
let project: string;
const urlOf = (...parts: string[]) => pathToFileURL(join(root, ...parts)).href;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "larkcode-preview-files-")));
  project = join(root, "project");
  await mkdir(join(project, "css"), { recursive: true });
  await mkdir(join(root, "project-two"));
  await Promise.all([
    writeFile(join(project, "index.html"), "page"),
    writeFile(join(project, "css", "my style.css"), "css"),
    writeFile(join(project, ".env"), "KEY=secret"),
    writeFile(join(project, ".env.example"), "KEY="),
    writeFile(join(root, "private.txt"), "private"),
    writeFile(join(root, "project-two", "private.txt"), "private"),
  ]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("previewFile", () => {
  it("gives a page the files of its folder, whatever their names and queries", async () => {
    const page = urlOf("project", "index.html");
    const style = urlOf("project", "css", "my style.css");

    expect(await previewFile(page, project)).toEqual({ ok: true, url: page });
    expect(await previewFile(`${style}?v=2#top`, project)).toEqual({ ok: true, url: style });
  });

  it("refuses files outside the folder, also in one whose name begins the same", async () => {
    for (const url of [
      urlOf("private.txt"),
      urlOf("project-two", "private.txt"),
      `${pathToFileURL(project).href}/../private.txt`,
    ]) {
      expect(await previewFile(url, project)).toEqual({
        ok: false,
        reason: expect.stringContaining("is outside the project"),
      });
    }
  });

  it("refuses every file to a page that has no folder, such as one from a dev server", async () => {
    expect(await previewFile(urlOf("project", "index.html"), undefined)).toMatchObject({ ok: false });
  });

  it("refuses addresses that name no path on this computer", async () => {
    expect(await previewFile(`${pathToFileURL(project).href}/css%2Fstyle.css`, project)).toMatchObject({ ok: false });
    expect(await previewFile("https://example.com/", project)).toMatchObject({ ok: false });
  });

  it("refuses env files, which hold the user's values, but not the example", async () => {
    expect(await previewFile(urlOf("project", ".env"), project)).toEqual({
      ok: false,
      reason: expect.stringContaining("is an env file"),
    });
    expect(await previewFile(urlOf("project", ".env.example"), project)).toMatchObject({ ok: true });
  });

  it("says when a file is missing", async () => {
    expect(await previewFile(urlOf("project", "logo.png"), project)).toEqual({
      ok: false,
      reason: `The page couldn't load ${urlOf("project", "logo.png")}: it doesn't exist or can't be read.`,
    });
  });

  // A junction needs no special rights on Windows, where a link to a file does.
  it("follows links before it decides, so none leads out of the folder", async () => {
    await symlink(root, join(project, "out"), "junction");
    await symlink(join(project, "css"), join(project, "styles"), "junction");

    expect(await previewFile(urlOf("project", "out", "private.txt"), project)).toMatchObject({ ok: false });
    expect(await previewFile(urlOf("project", "styles", "my style.css"), project)).toEqual({
      ok: true,
      url: urlOf("project", "css", "my style.css"),
    });
  });

  it("works when the folder itself is reached through a link", async () => {
    await symlink(project, join(root, "link"), "junction");

    expect(await previewFile(urlOf("link", "index.html"), join(root, "link"))).toMatchObject({ ok: true });
  });
});

describe("mayOpen", () => {
  it("keeps a page from a server on its site", () => {
    const page = "http://localhost:5173/";

    expect(mayOpen("http://localhost:5173/scores", page, undefined)).toBe(true);
    expect(mayOpen("https://evil.example/", page, undefined)).toBe(false);
    expect(mayOpen(urlOf("project", "index.html"), page, project)).toBe(false);
    expect(mayOpen("not a url", page, undefined)).toBe(false);
  });

  it("keeps a page opened from a file in its folder", () => {
    const page = urlOf("project", "index.html");

    expect(mayOpen(urlOf("project", "about.html"), page, project)).toBe(true);
    expect(mayOpen(urlOf("private.txt"), page, project)).toBe(false);
    expect(mayOpen("https://evil.example/", page, project)).toBe(false);
  });
});

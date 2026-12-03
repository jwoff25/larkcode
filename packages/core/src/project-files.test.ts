import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LarkCodeError } from "./errors.js";
import { removeProjectFile, writeProjectFile } from "./project-files.js";
import { useTempDirs } from "./test-utils.js";

const tempDir = useTempDirs();

describe("writeProjectFile and removeProjectFile", () => {
  it("writes a file, creating its folders, and removes it again", async () => {
    const root = await tempDir();

    await writeProjectFile(root, "src/deep/a.ts", "export {};\n");
    expect(await readFile(join(root, "src", "deep", "a.ts"), "utf8")).toBe("export {};\n");

    await removeProjectFile(root, "src/deep/a.ts");
    await expect(readFile(join(root, "src", "deep", "a.ts"), "utf8")).rejects.toThrow(/ENOENT/);
    await expect(removeProjectFile(root, "src/deep/a.ts")).resolves.toBeUndefined();
  });

  it.each([
    ["../outside.txt"],
    ["/etc/passwd"],
    [".harness/cursor.json"],
    [".git/config"],
    ["vendor/lib/.git/hooks/pre-commit"],
    ["app/.GIT/config"],
    ["app/.env"],
  ])("refuses %s", async (path) => {
    const root = await tempDir();
    await expect(writeProjectFile(root, path, "x")).rejects.toThrow(LarkCodeError);
    await expect(removeProjectFile(root, path)).rejects.toThrow(LarkCodeError);
  });

  // Creating symbolic links on Windows needs admin rights or developer mode, which CI runners don't have.
  it.skipIf(process.platform === "win32")("refuses to write through a symbolic link", async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await symlink(outside, join(root, "linked"));
    await writeFile(join(outside, "file.txt"), "theirs\n");

    await expect(writeProjectFile(root, "linked/file.txt", "mine\n")).rejects.toThrow(/linked is a symbolic link/);
    expect(await readFile(join(outside, "file.txt"), "utf8")).toBe("theirs\n");
  });
});

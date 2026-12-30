import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCommand } from "./checks.js";
import { useTempDirs } from "./test-utils.js";
import { sandboxed, writeProfile } from "./write-sandbox.js";

const tempDir = useTempDirs();

describe("a throwaway test's sandbox", () => {
  it("shuts the project off after what is open, and opens the copy the test runs in last", () => {
    expect(writeProfile(["/tmp"], '/tmp/my "app"', "/tmp/copy").split("\n").slice(2)).toEqual([
      "(deny file-write*)",
      '(allow file-write* (subpath "/tmp"))',
      '(deny file-write* (subpath "/tmp/my \\"app\\""))',
      '(allow file-write* (subpath "/tmp/copy"))',
    ]);
  });

  it.runIf(process.platform === "darwin")("lets a program write in its copy but not in the project", async () => {
    const [dir, project] = [await tempDir(), await tempDir()];
    const write = async (path: string) => {
      const script = `require("node:fs").writeFileSync(${JSON.stringify(path)}, "x")`;
      const command = await sandboxed([process.execPath, "-e", script], { dir, project });
      return (await runCommand(command, { cwd: dir, env: process.env, timeoutMs: 30_000 })).exitCode;
    };
    expect(await write(join(dir, "a.txt"))).toBe(0);
    expect(await write(join(project, "a.txt"))).not.toBe(0);
    expect(existsSync(join(project, "a.txt"))).toBe(false);
  });

  it.runIf(process.platform !== "darwin")("is macOS only", async () => {
    expect(await sandboxed(["node", "a.mjs"], { dir: "/a", project: "/b" })).toEqual(["node", "a.mjs"]);
  });
});

import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "@larkcode/schema";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Folders in the user's home where compilers and test runners keep their caches. */
const CACHES: readonly string[] = [
  "Library/Caches",
  ...[".cache", ".npm", ".bun", ".cargo", "go/pkg", ".gradle", ".m2", ".ivy2", ".sbt", ".nuget", ".composer"],
  ...[".bundle", ".gem", ".pub-cache", ".hex", ".mix", ".swiftpm", ".cabal", ".stack"],
];

/**
 * `command`, unable to write anywhere but in `dir`, temporary folders and tools' caches, and never in `project`: for a
 * throwaway test, which is a program the model made up and nobody has read. One stuck on a lockfile set out to
 * have npm rewrite the user's own. Only macOS has a tool for this that is always there; elsewhere it is `command` itself.
 */
export async function sandboxed(
  command: Command,
  { dir, project }: { dir: string; project: string },
): Promise<Command> {
  if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) return command;
  const caches = CACHES.map((folder) => join(homedir(), folder));
  const writable = await Promise.all([dir, tmpdir(), "/tmp", "/var/tmp", "/dev", ...caches].map(real));
  return [SANDBOX_EXEC, "-p", writeProfile(writable, await real(project), await real(dir)), ...command];
}

/** The sandbox's rules; the last one that matches a path decides. Pure. */
export function writeProfile(writable: readonly string[], project: string, dir: string): string {
  const under = (path: string) => `(subpath ${JSON.stringify(path)})`;
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${writable.map(under).join(" ")})`,
    `(deny file-write* ${under(project)})`,
    `(allow file-write* ${under(dir)})`,
  ].join("\n");
}

/** The path the system knows a folder by (`/tmp` is `/private/tmp` on macOS); itself when it doesn't exist. */
function real(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}
